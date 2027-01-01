import {fail} from '../log.ts';
import type {ColorMode} from './colorMode.ts';
import {fitTexture} from './fitTexture.ts';
import type {Gpu} from './Gpu.ts';

type CanvasTargetOptions = {
  /** Samples of MSAA. WebGPU guarantees only 1 and 4. 4 by default. */
  readonly samples?: 1 | 4;
  /** Upper limit of the canvas pixels per CSS pixel, to save memory and time. Less than 1 makes the picture coarse. */
  readonly maxPixelRatio?: number;
};

type Size = {
  readonly width: number;
  readonly height: number;
};

const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

const calculateCanvasSize = (cssSize: Size, pixelRatio: number, maxLength: number): Size => {
  const longer = Math.max(cssSize.width, cssSize.height) * pixelRatio;
  const scale = pixelRatio * Math.min(1, maxLength / longer);
  return {
    width: Math.max(1, Math.round(cssSize.width * scale)),
    height: Math.max(1, Math.round(cssSize.height * scale)),
  };
};

/** With MSAA, the samples are drawn to `view` and their average goes to `resolveTarget` */
type ColorAttachmentViews = {readonly view: GPUTextureView; readonly resolveTarget?: GPUTextureView};

/**
 * A canvas to draw to, with the depth and MSAA textures that follow its size. \
 * Changes of `samples` and `maxPixelRatio` apply from the first pass of a frame.
 */
class CanvasTarget {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  /** @internal */
  readonly gpu: Gpu;

  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly srgbFormat: GPUTextureFormat;
  private _samples: 1 | 4;
  private _maxPixelRatio: number;
  /** Does not change within a frame, because its passes draw over the same textures */
  private _frameSamples: 1 | 4;
  private depth: GPUTexture | null;
  private multisampled: GPUTexture | null;
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, canvas: HTMLCanvasElement | OffscreenCanvas, options: CanvasTargetOptions = {}) {
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) {
      fail('createCanvasTarget(): the canvas is already used for another kind of context, such as 2d. Use another canvas.');
    }
    this.gpu = gpu;
    this.canvas = canvas;
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.srgbFormat = `${this.format}-srgb` as GPUTextureFormat;
    this.depth = null;
    this.multisampled = null;
    this._isDisposed = false;
    this._samples = this._frameSamples = 4;
    this._maxPixelRatio = Infinity;
    this.samples = options.samples ?? 4;
    this.maxPixelRatio = options.maxPixelRatio ?? Infinity;

    if (!gpu.isLost) {
      context.configure({device: gpu.device, format: this.format, viewFormats: [this.srgbFormat]});
    }
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  get samples(): 1 | 4 {
    return this._samples;
  }

  set samples(samples: 1 | 4) {
    if (samples !== 1 && samples !== 4) {
      fail(`CanvasTarget: samples is ${samples}, but WebGPU allows only 1 and 4.`);
    }
    this._samples = samples;
  }

  get maxPixelRatio(): number {
    return this._maxPixelRatio;
  }

  set maxPixelRatio(ratio: number) {
    if (!(ratio > 0)) {
      fail(`CanvasTarget: maxPixelRatio is ${ratio}, but it must be more than 0.`);
    }
    this._maxPixelRatio = ratio;
  }

  /** @internal */
  get frameSamples(): 1 | 4 {
    return this._frameSamples;
  }

  /** @internal Applies the settings and the displayed size. Must be called only before the first pass of a frame. */
  prepare(): void {
    this._frameSamples = this._samples;
    this.resize();
  }

  /** @internal The same as `screen` of a framebuffer */
  get screen(): CanvasTarget {
    return this;
  }

  /** @internal */
  get pixels(): Size {
    return this.canvas;
  }

  /** @internal */
  getFormats(mode: ColorMode): [GPUTextureFormat] {
    return [mode === 'linear' ? this.srgbFormat : this.format];
  }

  private resize(): void {
    const {canvas, gpu, maxPixelRatio} = this;
    // an OffscreenCanvas has no displayed size, so its size is left to the user
    if (!('clientWidth' in canvas)) {
      return;
    }

    const cssSize = {width: canvas.clientWidth, height: canvas.clientHeight};
    const pixelRatio = Math.min(globalThis.devicePixelRatio, maxPixelRatio);
    const {width, height} = calculateCanvasSize(cssSize, pixelRatio, gpu.device.limits.maxTextureDimension2D);
    if (canvas.width === width && canvas.height === height) {
      return;
    }
    canvas.width = width;
    canvas.height = height;

    // Without a size in CSS, the displayed size follows canvas.width and would grow every frame.
    // 1px is allowed for rounding of the aspect ratio.
    if (Math.abs(canvas.clientWidth - cssSize.width) > 1) {
      canvas.style.width = `${cssSize.width}px`;
    }
    if (Math.abs(canvas.clientHeight - cssSize.height) > 1) {
      canvas.style.height = `${cssSize.height}px`;
    }
  }

  /** @internal */
  createColorAttachments(mode: ColorMode): [ColorAttachmentViews] {
    const [format] = this.getFormats(mode);
    const canvasView = this.context.getCurrentTexture().createView({format});
    if (this._frameSamples === 1) {
      this.multisampled?.destroy();
      this.multisampled = null;
      return [{view: canvasView}];
    }
    this.multisampled = this.fit(this.multisampled, this.format, [this.srgbFormat]);
    return [{view: this.multisampled.createView({format}), resolveTarget: canvasView}];
  }

  /** @internal */
  createDepthView(): GPUTextureView {
    this.depth = this.fit(this.depth, DEPTH_FORMAT, []);
    return this.depth.createView();
  }

  private fit(texture: GPUTexture | null, format: GPUTextureFormat, viewFormats: GPUTextureFormat[]): GPUTexture {
    const {canvas: {width, height}, _frameSamples: sampleCount} = this;
    return fitTexture(this.gpu.device, texture, {
      label: `gpusophila canvas ${format}`, width, height, format, viewFormats, sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.gpu.hasFrame) {
      fail('CanvasTarget.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    this._isDisposed = true;
    this.gpu.forget(this);
    this.depth?.destroy();
    this.multisampled?.destroy();
    this.context.unconfigure();
  }
}

export {CanvasTarget, DEPTH_FORMAT, calculateCanvasSize};
export type {CanvasTargetOptions, ColorAttachmentViews};
