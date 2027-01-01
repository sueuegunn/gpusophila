import type {Vector2, Vector4} from 'mathue';
import type {Camera} from '../camera/Camera.ts';
import {fail} from '../log.ts';
import {checkName} from '../shader/fields.ts';
import {CanvasTarget, DEPTH_FORMAT, type ColorAttachmentViews} from './CanvasTarget.ts';
import type {ColorMode} from './colorMode.ts';
import {fitTexture} from './fitTexture.ts';
import type {Gpu} from './Gpu.ts';
import type {PassOptions} from './Pass.ts';
import {alignUp} from './struct.ts';

// Every device can draw to these. Those that can be filtered can also have MSAA. The cost and its alignment are bytes of a pixel while drawing, from the WebGPU specification.
const FORMATS = {
  r8unorm: {type: 'f32', swizzle: 'r', cost: 1, align: 1, filterable: true},
  rg8unorm: {type: 'vec2f', swizzle: 'rg', cost: 2, align: 1, filterable: true},
  rgba8unorm: {type: 'vec4f', swizzle: 'rgba', cost: 8, align: 1, filterable: true},
  r16float: {type: 'f32', swizzle: 'r', cost: 2, align: 2, filterable: true},
  rg16float: {type: 'vec2f', swizzle: 'rg', cost: 4, align: 2, filterable: true},
  rgba16float: {type: 'vec4f', swizzle: 'rgba', cost: 8, align: 2, filterable: true},
  r32float: {type: 'f32', swizzle: 'r', cost: 4, align: 4, filterable: false},
  rg32float: {type: 'vec2f', swizzle: 'rg', cost: 8, align: 4, filterable: false},
  rgba32float: {type: 'vec4f', swizzle: 'rgba', cost: 16, align: 4, filterable: false},
} as const;

/** Keeps linear colors, which may be brighter than 1 */
const PICTURE_FORMAT = 'rgba16float';

/** 8 bits from 0 to 1, or 16 or 32 bits of any number, for 1, 2 or 4 numbers in each pixel */
type FramebufferFormat = keyof typeof FORMATS;

/** Textures by their names in shaders */
type FramebufferTextures = Readonly<Record<string, FramebufferFormat>>;

type TexelValue<Format extends FramebufferFormat> =
  Format extends `rgba${string}` ? Vector4 : Format extends `rg${string}` ? Vector2 : number;

type FramebufferOptions<Textures extends FramebufferTextures> = {
  /** A canvas to always have the same size as, or pixels */
  readonly size: CanvasTarget | {readonly width: number; readonly height: number};
  readonly textures: Textures;
  /** Ratio of each side to the canvas of `size`, more than 0 and up to 1. 1 by default. */
  readonly scale?: number;
  /** 4 smooths the edges of shapes by MSAA, and takes more memory. 32-bit floats can not have it. 1 by default. */
  readonly samples?: 1 | 4;
};

/** A framebuffer that `frame.beginPass()` can draw to. It must have only one texture. */
type PictureFramebuffer = Framebuffer<Readonly<Record<string, typeof PICTURE_FORMAT>>>;

type FramebufferPassOptions<Textures extends FramebufferTextures> =
  Pick<PassOptions, 'shadow' | 'shadowSamples' | 'ambient'> & {
    readonly target: Framebuffer<Textures>;
    readonly camera: Camera;
    /** There is no sunlight by default */
    readonly light?: PassOptions['light'];
    /** Fills every texture before drawing. Without this, the pass is drawn over what the framebuffer has. */
    readonly clear?: {readonly [Name in keyof Textures]: TexelValue<Textures[Name]>};
  };

/** Identifies the contents, because framebuffers with the same ones can replace each other */
const getTexturesKey = (textures: FramebufferTextures): string => {
  return Object.entries(textures).map(([name, format]) => `${name}: ${format}`).join(', ');
};

/** Throws at what WebGPU can not draw to */
const checkTextures = (declaredBy: string, textures: FramebufferTextures, {maxColorAttachments, maxColorAttachmentBytesPerSample}: GPUSupportedLimits): void => {
  const entries = Object.entries(textures);
  if (entries.length === 0 || entries.length > maxColorAttachments) {
    fail(`${declaredBy}: there are ${entries.length} textures, but there must be from 1 to ${maxColorAttachments}.`);
  }
  let bytes = 0;
  for (const [name, format] of entries) {
    checkName(declaredBy, name);
    if (!(format in FORMATS)) {
      fail(`${declaredBy}: ${name} has the unknown format "${format}". Use one of: ${Object.keys(FORMATS).join(', ')}`);
    }
    bytes = alignUp(bytes, FORMATS[format].align) + FORMATS[format].cost;
  }
  if (bytes > maxColorAttachmentBytesPerSample) {
    fail(`${declaredBy}: the textures take ${bytes} bytes for each pixel, but this GPU allows ${maxColorAttachmentBytesPerSample}. Use smaller formats.`);
  }
};

/** Throws at sizes and samples that no texture can have */
const checkShape = (gpu: Gpu, {size, textures, scale = 1, samples = 1}: FramebufferOptions<FramebufferTextures>): void => {
  const max = gpu.device.limits.maxTextureDimension2D;
  if (size instanceof CanvasTarget) {
    if (size.gpu !== gpu) {
      fail('createFramebuffer(): the canvas target of size was created by another Gpu. Create it with the same Gpu.');
    }
  } else if (![size.width, size.height].every((length) => Number.isInteger(length) && length > 0 && length <= max)) {
    fail(`createFramebuffer(): size is ${size.width} x ${size.height}, but both must be whole numbers from 1 to ${max}.`);
  } else if (scale !== 1) {
    fail('createFramebuffer(): scale is a ratio to a canvas, so it can not be used with a size in pixels.');
  }
  if (!(scale > 0 && scale <= 1)) {
    fail(`createFramebuffer(): scale is ${scale}, but it must be more than 0 and up to 1.`);
  }
  if (samples !== 1 && samples !== 4) {
    fail(`createFramebuffer(): samples is ${samples}, but WebGPU allows only 1 and 4.`);
  }
  const unsmoothed = Object.entries(textures).find(([, format]) => !FORMATS[format].filterable);
  if (samples === 4 && unsmoothed) {
    fail(`createFramebuffer(): samples is 4, but ${unsmoothed[0]} has the format "${unsmoothed[1]}", which can not have MSAA. Use 1, or a format of 8 or 16 bits.`);
  }
};

/** Textures that shaders draw to, and that other shaders read. What they mean is up to you. */
class Framebuffer<Textures extends FramebufferTextures = FramebufferTextures> {
  readonly textures: Textures;
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly texturesKey: string;
  /** @internal The same as that of a canvas target, but fixed */
  readonly frameSamples: 1 | 4;
  private readonly size: FramebufferOptions<Textures>['size'];
  private readonly scale: number;
  private readonly names: readonly string[];
  private colors: readonly GPUTexture[];
  /** Empty without MSAA */
  private multisampled: readonly GPUTexture[];
  private depth: GPUTexture | null;
  private _views: readonly GPUTextureView[];
  private _hasPicture: boolean;
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, options: FramebufferOptions<Textures>) {
    const {size, textures, scale = 1, samples = 1} = options;
    checkTextures('createFramebuffer()', textures, gpu.device.limits);
    checkShape(gpu, options);
    this.gpu = gpu;
    this.size = size;
    this.scale = scale;
    this.frameSamples = samples;
    this.textures = textures;
    this.texturesKey = getTexturesKey(textures);
    this.names = Object.keys(textures);
    this.colors = [];
    this.multisampled = [];
    this.depth = null;
    this._views = [];
    this._hasPicture = false;
    this._isDisposed = false;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /** @internal */
  get hasPicture(): boolean {
    return this._hasPicture;
  }

  /** @internal In the order of the names. Another array after the size changes. */
  get views(): readonly GPUTextureView[] {
    return this._views;
  }

  /** @internal The canvas that decides the size */
  get screen(): CanvasTarget | null {
    return this.size instanceof CanvasTarget ? this.size : null;
  }

  /** @internal */
  get pixels(): {readonly width: number; readonly height: number} {
    const {size, scale} = this;
    if (!(size instanceof CanvasTarget)) {
      return size;
    }
    const {width, height} = size.canvas;
    return {width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale))};
  }

  /** @internal */
  getFormats(_mode: ColorMode): GPUTextureFormat[] {
    return Object.values(this.textures);
  }

  /** @internal Throws if the colors of models can not be drawn to this */
  assertPicture(mode: ColorMode): void {
    if (this.texturesKey !== `${this.names[0]}: ${PICTURE_FORMAT}`) {
      fail(`beginPass(): the target has {${this.texturesKey}}, but it must have only one texture, whose format is ${PICTURE_FORMAT}. To write other things, use frame.beginFramebufferPass().`);
    }
    if (mode !== 'linear') {
      fail(`beginPass(): colorMode is "${mode}", but a framebuffer keeps linear colors. Use "linear".`);
    }
  }

  /** @internal Throws if there is a mistake in `clear` */
  toClearColors(clear: Readonly<Record<string, unknown>> | undefined): GPUColor[] | null {
    if (!clear) {
      return null;
    }
    return this.names.map((name) => {
      const value = clear[name];
      const elements = typeof value === 'number' ? [value] : [...(value as Vector4 | undefined)?.elements ?? []];
      const {length} = FORMATS[this.textures[name]].swizzle;
      if (elements.length !== length || elements.some(Number.isNaN)) {
        fail(`beginFramebufferPass(): clear.${name} is ${value === undefined ? 'missing' : 'not a valid value'}. Give a ${['number', 'Vector2', '', 'Vector4'][length - 1]}.`);
      }
      const [r, g = 0, b = 0, a = 0] = elements;
      return {r, g, b, a};
    });
  }

  /** @internal Follows the size, and returns what to draw to */
  createAttachments(clearColors: readonly GPUColor[] | null): GPURenderPassDescriptor {
    this.fit();
    if (!clearColors && !this._hasPicture) {
      fail('beginFramebufferPass(): the framebuffer has no picture to draw over, because it is new or its size has changed. Give clear.');
    }
    return {
      label: 'gpusophila framebuffer pass',
      colorAttachments: this.createColorAttachments('linear').map((views, index) => ({
        ...views, loadOp: clearColors ? 'clear' : 'load', clearValue: clearColors?.[index], storeOp: 'store',
      })),
      depthStencilAttachment: {
        view: this.createDepthView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard',
      },
    };
  }

  /** @internal Follows the size. What is drawn to these can be read afterwards. */
  createColorAttachments(_mode: ColorMode): ColorAttachmentViews[] {
    this.fit();
    this._hasPicture = true;
    return this._views.map((view, index) => {
      const samples = this.multisampled[index];
      return samples ? {view: samples.createView(), resolveTarget: view} : {view};
    });
  }

  /** @internal */
  createDepthView(): GPUTextureView {
    const {gpu: {device}, pixels: {width, height}, frameSamples: sampleCount} = this;
    this.depth = fitTexture(device, this.depth, {
      label: 'gpusophila framebuffer', width, height, format: DEPTH_FORMAT, sampleCount, usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    return this.depth.createView();
  }

  private fit(): void {
    const colors = this.fitColors(this.colors, 1, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    if (this.frameSamples > 1) {
      this.multisampled = this.fitColors(this.multisampled, this.frameSamples, GPUTextureUsage.RENDER_ATTACHMENT);
    }
    if (colors[0] !== this.colors[0]) {
      this.colors = colors;
      this._views = colors.map((texture) => texture.createView());
      this._hasPicture = false;
    }
  }

  private fitColors(textures: readonly GPUTexture[], sampleCount: number, usage: GPUTextureUsageFlags): GPUTexture[] {
    const {gpu: {device}, pixels: {width, height}} = this;
    return this.names.map((name, index) => fitTexture(device, textures[index] ?? null, {
      label: `gpusophila framebuffer ${name}`, width, height, format: this.textures[name], sampleCount, usage,
    }));
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.gpu.hasFrame) {
      fail('Framebuffer.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    this._isDisposed = true;
    this.gpu.forget(this);
    [...this.colors, ...this.multisampled].forEach((texture) => texture.destroy());
    this.depth?.destroy();
    this._views = [];
  }
}

export {FORMATS, Framebuffer, checkTextures, getTexturesKey};
export type {FramebufferFormat, FramebufferOptions, FramebufferPassOptions, FramebufferTextures, PictureFramebuffer};
