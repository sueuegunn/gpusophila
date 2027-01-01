import {fail} from '../log.ts';
import type {CanvasTarget} from './CanvasTarget.ts';
import {toAttachmentColor} from './colorMode.ts';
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
    const {gpu, encoder, drawnTargets} = this;
    const {target, clear, viewport = WHOLE, colorMode = 'linear'} = options;
    if (this._isSubmitted) {
      fail('beginPass(): the frame has already been submitted. Call gpu.beginFrame() for a new frame.');
    }
    if (this.pass && !this.pass.isEnded) {
      fail('beginPass(): the previous pass has not ended. Call pass.end() first.');
    }
    if (target.gpu !== gpu) {
      fail('beginPass(): the target was created by another Gpu. Use gpu.createCanvasTarget() of the same Gpu.');
    }
    if (target.isDisposed) {
      fail('beginPass(): the target has already been disposed.');
    }

    const isFirst = !drawnTargets.has(target);
    if (isFirst && !gpu.isLost) {
      target.resize();
    }
    const {width, height} = target.canvas;
    const rect = toPixelRect(viewport, width, height);
    const aspect = Math.max(1, rect.width) / Math.max(1, rect.height);

    // checks the camera and the light even if nothing is drawn
    writePassUniforms(uniforms, options, aspect, colorMode);

    if (!encoder || gpu.isLost) {
      this.pass = new Pass(this, null, target, colorMode);
      return this.pass;
    }

    const isWhole = rect.width === width && rect.height === height;
    const color = target.createColorAttachment(colorMode);
    const passEncoder = encoder.beginRenderPass({
      label: 'gpusophila pass',
      colorAttachments: [{
        ...color,
        // the textures may have the picture of an older frame, so the first pass always clears them
        loadOp: isFirst || (clear && isWhole) ? 'clear' : 'load',
        clearValue: clear && isWhole ? toAttachmentColor(clear, colorMode) : BLACK,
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
    drawnTargets.add(target);

    passEncoder.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
    passEncoder.setScissorRect(rect.x, rect.y, rect.width, rect.height);

    const slot = gpu.passArena.allocate();
    const {data, bindGroup} = gpu.passArena.current;
    data.set(uniforms, slot * PASS_BYTE_STRIDE / 4);
    passEncoder.setBindGroup(0, bindGroup, [slot * PASS_BYTE_STRIDE]);

    this.pass = new Pass(this, passEncoder, target, colorMode);
    if (clear && !isWhole) {
      // loadOp can only clear the whole target
      gpu.regionClearer.draw(this.pass);
    }
    return this.pass;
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
