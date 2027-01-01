import {fail} from '../log.ts';
import type {ColorMode} from './colorMode.ts';
import type {Gpu} from './Gpu.ts';

type CanvasTargetOptions = {
  /** Samples of MSAA. WebGPU guarantees only 1 and 4. 4 by default. */
  readonly samples?: 1 | 4;
  /** Upper limit of the canvas pixels per CSS pixel, to save memory and time on high-resolution screens */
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

/** A canvas to draw to, with the depth and MSAA textures that follow its size */
class CanvasTarget {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly samples: 1 | 4;
  readonly maxPixelRatio: number;
  /** @internal */
  readonly gpu: Gpu;

  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly srgbFormat: GPUTextureFormat;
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
    this.samples = options.samples ?? 4;
    this.maxPixelRatio = options.maxPixelRatio ?? Infinity;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.srgbFormat = `${this.format}-srgb` as GPUTextureFormat;
    this.depth = null;
    this.multisampled = null;
    this._isDisposed = false;

    if (!gpu.isLost) {
      context.configure({device: gpu.device, format: this.format, viewFormats: [this.srgbFormat]});
    }
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /** @internal */
  getFormat(mode: ColorMode): GPUTextureFormat {
    return mode === 'linear' ? this.srgbFormat : this.format;
  }

  /** @internal Fits the canvas to its displayed size. Must be called only before the first pass of a frame. */
  resize(): void {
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
  createColorAttachment(mode: ColorMode): {view: GPUTextureView; resolveTarget?: GPUTextureView} {
    const format = this.getFormat(mode);
    const canvasView = this.context.getCurrentTexture().createView({format});
    if (this.samples === 1) {
      return {view: canvasView};
    }
    this.multisampled = this.fitTexture(this.multisampled, this.format, [this.srgbFormat]);
    return {view: this.multisampled.createView({format}), resolveTarget: canvasView};
  }

  /** @internal */
  createDepthView(): GPUTextureView {
    this.depth = this.fitTexture(this.depth, DEPTH_FORMAT, []);
    return this.depth.createView();
  }

  private fitTexture(texture: GPUTexture | null, format: GPUTextureFormat, viewFormats: GPUTextureFormat[]): GPUTexture {
    const {width, height} = this.canvas;
    if (texture && texture.width === width && texture.height === height) {
      return texture;
    }
    texture?.destroy();
    return this.gpu.device.createTexture({
      label: `gpusophila canvas ${format}`,
      size: {width, height},
      format,
      viewFormats,
      sampleCount: this.samples,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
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
    this.gpu.forgetTarget(this);
    this.depth?.destroy();
    this.multisampled?.destroy();
    this.context.unconfigure();
  }
}

export {CanvasTarget, DEPTH_FORMAT, calculateCanvasSize};
export type {CanvasTargetOptions};
