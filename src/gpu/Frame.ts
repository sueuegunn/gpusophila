import type {Color} from '../Color.ts';
import {fail} from '../log.ts';
import {DEPTH_FORMAT, type CanvasTarget} from './CanvasTarget.ts';
import {toAttachmentColor, type ColorMode} from './colorMode.ts';
import type {Gpu} from './Gpu.ts';
import {
  Pass, PASS_BYTE_STRIDE, PassStruct, writePassUniforms, writeShadowPassUniforms, type PassOptions,
} from './Pass.ts';
import {SHADOW_FORMAT, type ShadowMap, type ShadowPassOptions} from './ShadowMap.ts';
import type {ComputeOptions, ComputeShader} from '../shader/ComputeShader.ts';
import type {UniformFields} from '../shader/fields.ts';
import type {BufferDeclarations} from '../shader/ShaderInputs.ts';
import {toPixelRect, type Viewport} from './Viewport.ts';

const WHOLE: Viewport = {x: 0, y: 0, width: 1, height: 1};
const BLACK: GPUColorDict = {r: 0, g: 0, b: 0, a: 1};

const SHADOW_PASS_FORMAT = {color: null, depth: SHADOW_FORMAT, samples: 1, colorMode: 'linear'} as const;

const uniforms = new Float32Array(PassStruct.byteSize / 4);

class Frame {
  /** @internal */
  readonly gpu: Gpu;
  /** `null` if the device was lost */
  private readonly encoder: GPUCommandEncoder | null;
  /** Targets that already have a picture of this frame */
  private readonly drawnTargets: Set<CanvasTarget>;
  private pass: Pass | null;
  private _isSubmitted: boolean;

  /** @internal */
  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.encoder = gpu.isLost ? null : gpu.device.createCommandEncoder({label: 'gpusophila frame'});
    this.drawnTargets = new Set();
    this.pass = null;
    this._isSubmitted = false;
  }

  get isSubmitted(): boolean {
    return this._isSubmitted;
  }

  beginPass(options: PassOptions): Pass {
    const {target, clear, shadow = null, viewport = WHOLE, colorMode = 'linear'} = options;
    this.assertCanBegin('beginPass()', target);
    if (shadow) {
      this.assertTarget('beginPass()', shadow);
    }
    if (!this.gpu.isLost && !this.drawnTargets.has(target)) {
      target.prepare();
    }

    const {width, height} = target.canvas;
    const rect = toPixelRect(viewport, width, height);
    const aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
    // checks the camera and the light even if nothing is drawn
    writePassUniforms(uniforms, options, aspect, colorMode);

    const isWhole = rect.width === width && rect.height === height;
    const encoder = this.beginEncoder(target, colorMode, isWhole ? clear : undefined);
    this.pass = new Pass(this, encoder, {
      color: target.getFormat(colorMode), depth: DEPTH_FORMAT, samples: target.frameSamples, colorMode,
    });
    if (encoder) {
      encoder.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
      encoder.setScissorRect(rect.x, rect.y, rect.width, rect.height);
      this.bindUniforms(encoder, shadow);
    }
    if (clear && !isWhole) {
      // loadOp can only clear the whole target
      this.gpu.regionClearer.draw(this.pass);
    }
    return this.pass;
  }

  /**
   * Draws the depth seen from the light, for the `shadow` of later passes. \
   * The shadow map keeps its picture, so if nothing moves, this can be skipped in the next frames.
   */
  beginShadowPass(options: ShadowPassOptions): Pass {
    const {target} = options;
    this.assertCanBegin('beginShadowPass()', target);
    target.look(options);
    writeShadowPassUniforms(uniforms, target);

    const encoder = this.gpu.isLost || !this.encoder ? null : this.encoder.beginRenderPass({
      label: 'gpusophila shadow pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: target.textureView,
        depthLoadOp: 'clear',
        depthClearValue: 1,
        depthStoreOp: 'store',
      },
    });
    if (encoder) {
      // a texture can not be read while it is drawn to
      this.bindUniforms(encoder, null);
    }
    this.pass = new Pass(this, encoder, SHADOW_PASS_FORMAT);
    return this.pass;
  }

  /**
   * Runs the code of the shader `count` times at once, in no particular order. \
   * What it writes is seen by everything after it, so call it before the passes that use the results.
   */
  compute<Uniforms extends UniformFields, Buffers extends BufferDeclarations>(
    shader: ComputeShader<Uniforms, Buffers>,
    options: NoInfer<ComputeOptions<Uniforms, Buffers>>,
  ): void {
    this.assertBetweenPasses('frame.compute()');
    if (shader.gpu !== this.gpu) {
      fail('frame.compute(): the shader was created by another Gpu. Create it with the same Gpu.');
    }
    if (this.encoder && !this.gpu.isLost) {
      shader.run(this.encoder, options);
    }
  }

  private assertCanBegin(name: string, target: CanvasTarget | ShadowMap): void {
    this.assertBetweenPasses(name);
    this.assertTarget(name, target);
  }

  private assertBetweenPasses(name: string): void {
    if (this._isSubmitted) {
      fail(`${name}: the frame has already been submitted. Call gpu.beginFrame() for a new frame.`);
    }
    if (this.pass && !this.pass.isEnded) {
      fail(`${name}: the previous pass has not ended. Call pass.end() first.`);
    }
  }

  private assertTarget(name: string, target: CanvasTarget | ShadowMap): void {
    if (target.gpu !== this.gpu) {
      fail(`${name}: the target or the shadow map was created by another Gpu. Create it with the same Gpu.`);
    }
    if (target.isDisposed) {
      fail(`${name}: the target or the shadow map has already been disposed.`);
    }
  }

  /** Returns `null` if the device was lost */
  private beginEncoder(target: CanvasTarget, colorMode: ColorMode, clear?: Color): GPURenderPassEncoder | null {
    const {encoder, drawnTargets} = this;
    if (!encoder || this.gpu.isLost) {
      return null;
    }

    // the textures may have the picture of an older frame, so the first pass always clears them
    const isFirst = !drawnTargets.has(target);
    drawnTargets.add(target);
    const {view, resolveTarget} = target.createColorAttachment(colorMode);
    return encoder.beginRenderPass({
      label: 'gpusophila pass',
      colorAttachments: [{
        view,
        resolveTarget,
        loadOp: isFirst || clear ? 'clear' : 'load',
        clearValue: clear ? toAttachmentColor(clear, colorMode) : BLACK,
        // the next pass may be drawn over this
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: target.createDepthView(),
        depthLoadOp: 'clear',
        depthClearValue: 1,
        depthStoreOp: 'discard',
      },
    });
  }

  private bindUniforms(encoder: GPURenderPassEncoder, shadow: ShadowMap | null): void {
    const {passes, passBindGroups} = this.gpu.frameData;
    const byteOffset = passes.allocate() * PASS_BYTE_STRIDE;
    passes.data.set(uniforms, byteOffset / 4);
    encoder.setBindGroup(0, passBindGroups.get(passes.chunkIndex, shadow), [byteOffset]);
  }

  submit(): void {
    if (this._isSubmitted) {
      fail('frame.submit(): the frame has already been submitted.');
    }
    if (this.pass && !this.pass.isEnded) {
      fail('frame.submit(): the last pass has not ended. Call pass.end() first.');
    }
    this._isSubmitted = true;
    this.gpu.finishFrame(this.encoder);
  }

  /** @internal */
  abandon(): void {
    this._isSubmitted = true;
  }
}

export {Frame};
