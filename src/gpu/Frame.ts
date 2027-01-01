import type {Color} from '../Color.ts';
import {fail} from '../log.ts';
import type {CanvasTarget} from './CanvasTarget.ts';
import {toAttachmentColor, type ColorMode} from './colorMode.ts';
import type {Gpu} from './Gpu.ts';
import {Pass, PASS_BYTE_STRIDE, PassStruct, writePassUniforms, type PassOptions} from './Pass.ts';
import {toPixelRect, type Viewport} from './Viewport.ts';

const WHOLE: Viewport = {x: 0, y: 0, width: 1, height: 1};
const BLACK: GPUColorDict = {r: 0, g: 0, b: 0, a: 1};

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
    const {target, clear, viewport = WHOLE, colorMode = 'linear'} = options;
    this.assertCanBegin(target);
    if (!this.gpu.isLost && !this.drawnTargets.has(target)) {
      target.resize();
    }

    const {width, height} = target.canvas;
    const rect = toPixelRect(viewport, width, height);
    const aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
    // checks the camera and the light even if nothing is drawn
    writePassUniforms(uniforms, options, aspect, colorMode);

    const isWhole = rect.width === width && rect.height === height;
    const encoder = this.beginEncoder(target, colorMode, isWhole ? clear : undefined);
    this.pass = new Pass(this, encoder, target, colorMode);
    if (encoder) {
      encoder.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
      encoder.setScissorRect(rect.x, rect.y, rect.width, rect.height);
      this.bindUniforms(encoder);
    }
    if (clear && !isWhole) {
      // loadOp can only clear the whole target
      this.gpu.regionClearer.draw(this.pass);
    }
    return this.pass;
  }

  private assertCanBegin(target: CanvasTarget): void {
    if (this._isSubmitted) {
      fail('beginPass(): the frame has already been submitted. Call gpu.beginFrame() for a new frame.');
    }
    if (this.pass && !this.pass.isEnded) {
      fail('beginPass(): the previous pass has not ended. Call pass.end() first.');
    }
    if (target.gpu !== this.gpu) {
      fail('beginPass(): the target was created by another Gpu. Use gpu.createCanvasTarget() of the same Gpu.');
    }
    if (target.isDisposed) {
      fail('beginPass(): the target has already been disposed.');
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

  private bindUniforms(encoder: GPURenderPassEncoder): void {
    const {passes, passBindGroups} = this.gpu.frameData;
    const byteOffset = passes.allocate() * PASS_BYTE_STRIDE;
    passes.data.set(uniforms, byteOffset / 4);
    encoder.setBindGroup(0, passBindGroups.get(passes.chunkIndex), [byteOffset]);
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
