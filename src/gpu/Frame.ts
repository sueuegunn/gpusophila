import {Vector3} from 'mathue';
import {Color} from '../Color.ts';
import {DirectionalLight} from '../light/DirectionalLight.ts';
import {fail} from '../log.ts';
import {OCCLUSION_DEPTH_FORMAT, type AmbientOcclusion, type DepthPassOptions} from './AmbientOcclusion.ts';
import {DEPTH_FORMAT, type CanvasTarget} from './CanvasTarget.ts';
import {toAttachmentColor, type ColorMode} from './colorMode.ts';
import {Framebuffer, type FramebufferPassOptions, type FramebufferTextures} from './Framebuffer.ts';
import type {Gpu} from './Gpu.ts';
import {
  Pass, PASS_BYTE_STRIDE, PassStruct, writeDepthPassUniforms, writePassUniforms, writeShadowPassUniforms, type PassOptions,
} from './Pass.ts';
import {SHADOW_FORMAT, type ShadowMap, type ShadowPassOptions} from './ShadowMap.ts';
import type {ComputeOptions, ComputeShader} from '../shader/ComputeShader.ts';
import type {UniformFields} from '../shader/fields.ts';
import type {RunScreenOptions, ScreenShader, ScreenShaderTarget} from '../shader/ScreenShader.ts';
import type {BufferDeclarations, TextureDeclarations} from '../shader/ShaderInputs.ts';
import {toPixelRect, type Viewport} from './Viewport.ts';

type FrameTarget = AmbientOcclusion | CanvasTarget | ShadowMap | Framebuffer;

const WHOLE: Viewport = {x: 0, y: 0, width: 1, height: 1};
const BLACK: GPUColorDict = {r: 0, g: 0, b: 0, a: 1};

const SHADOW_PASS_FORMAT = {kind: 'shadow', color: null, depth: SHADOW_FORMAT, samples: 1, colorMode: 'linear'} as const;

const FRAMEBUFFER_PASS_FORMAT = {kind: 'framebuffer', color: null, depth: DEPTH_FORMAT, samples: 1, colorMode: 'linear'} as const;

const DEPTH_PASS_FORMAT = {kind: 'depth', color: null, depth: OCCLUSION_DEPTH_FORMAT, samples: 1, colorMode: 'linear'} as const;

const NO_LIGHT = new DirectionalLight({direction: new Vector3(0, -1, 0), color: Color.linear(0, 0, 0), intensity: 0});

const uniforms = new Float32Array(PassStruct.byteSize / 4);

class Frame {
  /** @internal */
  readonly gpu: Gpu;
  /** `null` if the device was lost */
  private readonly encoder: GPUCommandEncoder | null;
  /** Targets whose settings and size are fixed for this frame */
  private readonly preparedTargets: Set<CanvasTarget>;
  /** Targets that already have a picture of this frame */
  private readonly drawnTargets: Set<CanvasTarget | Framebuffer>;
  private pass: Pass | null;
  private _isSubmitted: boolean;

  /** @internal */
  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.encoder = gpu.isLost ? null : gpu.device.createCommandEncoder({label: 'gpusophila frame'});
    this.preparedTargets = new Set();
    this.drawnTargets = new Set();
    this.pass = null;
    this._isSubmitted = false;
  }

  get isSubmitted(): boolean {
    return this._isSubmitted;
  }

  beginPass(options: PassOptions): Pass {
    const {target, clear, shadow = null, occlusion = null, viewport = WHOLE, colorMode = 'linear'} = options;
    this.assertCanBegin('beginPass()', target);
    if (shadow) {
      this.assertTarget('beginPass()', shadow);
    }
    if (occlusion) {
      this.assertTarget('beginPass()', occlusion);
    }
    const framebuffer = target instanceof Framebuffer ? target : undefined;
    framebuffer?.assertPicture(colorMode);
    this.prepareTarget('beginPass()', target);

    const {width, height} = target.pixels;
    const rect = toPixelRect(viewport, width, height);
    const aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
    // checks the camera and the light even if nothing is drawn
    const isWhole = rect.width === width && rect.height === height;
    writePassUniforms(uniforms, options, target.pixels, aspect, colorMode, (viewProjection) => {
      if (!this.gpu.isLost) {
        occlusion?.assertFits(target, viewProjection, isWhole);
      }
    });

    const encoder = this.beginEncoder(target, colorMode, isWhole ? clear : undefined);
    this.pass = new Pass(this, encoder, {framebuffer, format: {
      kind: 'screen', color: target.getFormats(colorMode)[0], depth: DEPTH_FORMAT, samples: target.frameSamples, colorMode,
    }});
    if (encoder) {
      encoder.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
      encoder.setScissorRect(rect.x, rect.y, rect.width, rect.height);
      this.bindUniforms(encoder, shadow, occlusion);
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
    this.pass = new Pass(this, encoder, {format: SHADOW_PASS_FORMAT});
    return this.pass;
  }

  /**
   * Draws the depth seen from the camera, for the `occlusion` of a later pass. \
   * Draw the same solid things as in that pass. `pass.end()` calculates the result.
   */
  beginDepthPass(options: DepthPassOptions): Pass {
    const {target} = options;
    this.assertCanBegin('beginDepthPass()', target);
    this.prepareTarget('beginDepthPass()', target);
    writeDepthPassUniforms(uniforms, options, target.screen.canvas);
    const eye = uniforms.slice(PassStruct.offsets.eye, PassStruct.offsets.eye + 4);

    const commands = this.gpu.isLost ? null : this.encoder;
    const encoder = commands && commands.beginRenderPass(target.createAttachments());
    if (encoder) {
      this.bindUniforms(encoder, null);
    }
    this.pass = new Pass(this, encoder, {format: DEPTH_PASS_FORMAT, onEnd: () => commands && target.calculate(commands, eye)});
    return this.pass;
  }

  /** Draws with renderers that have a `target`, for the shaders of later passes to read. It always covers the whole framebuffer. */
  beginFramebufferPass<Textures extends FramebufferTextures>(options: FramebufferPassOptions<Textures>): Pass {
    const {target, clear, light = NO_LIGHT, shadow = null} = options;
    const name = 'beginFramebufferPass()';
    this.assertCanBegin(name, target);
    if (shadow) {
      this.assertTarget(name, shadow);
    }
    this.prepareTarget(name, target);
    const {width, height} = target.pixels;
    writePassUniforms(uniforms, {...options, light, clear: undefined}, target.pixels, width / height, 'linear');
    const clearColors = target.toClearColors(clear);

    const encoder = this.gpu.isLost || !this.encoder ? null : this.encoder.beginRenderPass(target.createAttachments(clearColors));
    this.drawnTargets.add(target);
    if (encoder) {
      this.bindUniforms(encoder, shadow);
    }
    this.pass = new Pass(this, encoder, {format: FRAMEBUFFER_PASS_FORMAT, framebuffer: target});
    return this.pass;
  }

  /** Applies the settings and the size of the canvas that decides the size of the target */
  private prepareTarget(name: string, {screen}: {readonly screen: CanvasTarget | null}): void {
    if (!screen) {
      return;
    }
    this.assertTarget(name, screen);
    if (!this.gpu.isLost && !this.preparedTargets.has(screen)) {
      this.preparedTargets.add(screen);
      screen.prepare();
    }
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

  /**
   * Runs the code of the shader for every pixel of the target, such as to change a picture that was drawn to a framebuffer. \
   * A later `beginPass()` of the same target without `clear` is drawn over the result.
   */
  runScreen<
    Uniforms extends UniformFields, Buffers extends BufferDeclarations<'read'>, Textures extends TextureDeclarations, Target extends ScreenShaderTarget,
  >(
    shader: ScreenShader<Uniforms, Buffers, Textures, Target>,
    options: NoInfer<RunScreenOptions<Uniforms, Buffers, Textures, Target>>,
  ): void {
    const name = 'frame.runScreen()';
    const target: CanvasTarget | Framebuffer = options.target;
    this.assertCanBegin(name, target);
    if (shader.gpu !== this.gpu) {
      fail(`${name}: the shader was created by another Gpu. Create it with the same Gpu.`);
    }
    shader.assertFits(target);
    this.prepareTarget(name, target);
    if (this.encoder && !this.gpu.isLost) {
      shader.run(this.encoder, target, options);
      this.drawnTargets.add(target);
    }
  }

  private assertCanBegin(name: string, target: FrameTarget): void {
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

  private assertTarget(name: string, target: FrameTarget): void {
    if (target.gpu !== this.gpu) {
      fail(`${name}: the target, or something that the pass uses, was created by another Gpu. Create it with the same Gpu.`);
    }
    if (target.isDisposed) {
      fail(`${name}: the target, or something that the pass uses, has already been disposed.`);
    }
  }

  /** Returns `null` if the device was lost */
  private beginEncoder(target: CanvasTarget | Framebuffer, colorMode: ColorMode, clear?: Color): GPURenderPassEncoder | null {
    const {encoder, drawnTargets} = this;
    if (!encoder || this.gpu.isLost) {
      return null;
    }

    // the textures may have the picture of an older frame, so the first pass always clears them
    const isFirst = !drawnTargets.has(target);
    drawnTargets.add(target);
    const [{view, resolveTarget}] = target.createColorAttachments(colorMode);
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

  private bindUniforms(encoder: GPURenderPassEncoder, shadow: ShadowMap | null, occlusion: AmbientOcclusion | null = null): void {
    const {passes, passBindGroups} = this.gpu.frameData;
    const byteOffset = passes.allocate() * PASS_BYTE_STRIDE;
    passes.data.set(uniforms, byteOffset / 4);
    encoder.setBindGroup(0, passBindGroups.get(passes.chunkIndex, shadow, occlusion), [byteOffset]);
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
