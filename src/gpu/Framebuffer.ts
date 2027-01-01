import type {Vector2, Vector4} from 'mathue';
import type {Camera} from '../camera/Camera.ts';
import {fail} from '../log.ts';
import {checkName} from '../shader/fields.ts';
import {CanvasTarget, DEPTH_FORMAT} from './CanvasTarget.ts';
import {fitTexture} from './fitTexture.ts';
import type {Gpu} from './Gpu.ts';
import type {PassOptions} from './Pass.ts';
import {alignUp} from './struct.ts';

// Every device can draw to these. The cost and its alignment are bytes of a pixel while drawing, from the WebGPU specification.
const FORMATS = {
  r8unorm: {type: 'f32', swizzle: 'r', cost: 1, align: 1},
  rg8unorm: {type: 'vec2f', swizzle: 'rg', cost: 2, align: 1},
  rgba8unorm: {type: 'vec4f', swizzle: 'rgba', cost: 8, align: 1},
  r16float: {type: 'f32', swizzle: 'r', cost: 2, align: 2},
  rg16float: {type: 'vec2f', swizzle: 'rg', cost: 4, align: 2},
  rgba16float: {type: 'vec4f', swizzle: 'rgba', cost: 8, align: 2},
  r32float: {type: 'f32', swizzle: 'r', cost: 4, align: 4},
  rg32float: {type: 'vec2f', swizzle: 'rg', cost: 8, align: 4},
  rgba32float: {type: 'vec4f', swizzle: 'rgba', cost: 16, align: 4},
} as const;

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
};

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

/** Textures that shaders draw to, and that other shaders read. What they mean is up to you. */
class Framebuffer<Textures extends FramebufferTextures = FramebufferTextures> {
  readonly textures: Textures;
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly texturesKey: string;
  private readonly size: FramebufferOptions<Textures>['size'];
  private readonly names: readonly string[];
  private colors: readonly GPUTexture[];
  private depth: GPUTexture | null;
  private _views: readonly GPUTextureView[];
  private _hasPicture: boolean;
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, {size, textures}: FramebufferOptions<Textures>) {
    const {limits} = gpu.device;
    checkTextures('createFramebuffer()', textures, limits);
    if (size instanceof CanvasTarget) {
      if (size.gpu !== gpu) {
        fail('createFramebuffer(): the canvas target of size was created by another Gpu. Create it with the same Gpu.');
      }
    } else if (![size.width, size.height].every((length) => Number.isInteger(length) && length > 0 && length <= limits.maxTextureDimension2D)) {
      fail(`createFramebuffer(): size is ${size.width} x ${size.height}, but both must be whole numbers from 1 to ${limits.maxTextureDimension2D}.`);
    }
    this.gpu = gpu;
    this.size = size;
    this.textures = textures;
    this.texturesKey = getTexturesKey(textures);
    this.names = Object.keys(textures);
    this.colors = [];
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
    return this.size instanceof CanvasTarget ? this.size.canvas : this.size;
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
    this._hasPicture = true;
    return {
      label: 'gpusophila framebuffer pass',
      colorAttachments: this._views.map((view, index) => ({
        view, loadOp: clearColors ? 'clear' : 'load', clearValue: clearColors?.[index], storeOp: 'store',
      })),
      depthStencilAttachment: {
        view: this.depth!.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard',
      },
    };
  }

  private fit(): void {
    const {gpu: {device}, pixels: {width, height}} = this;
    const label = 'gpusophila framebuffer';
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const colors = this.names.map((name, index) => {
      return fitTexture(device, this.colors[index] ?? null, {label: `${label} ${name}`, width, height, format: this.textures[name], usage});
    });
    this.depth = fitTexture(device, this.depth, {label, width, height, format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT});
    if (colors[0] !== this.colors[0]) {
      this.colors = colors;
      this._views = colors.map((texture) => texture.createView());
      this._hasPicture = false;
    }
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
    this.colors.forEach((texture) => texture.destroy());
    this.depth?.destroy();
    this._views = [];
  }
}

export {FORMATS, Framebuffer, checkTextures, getTexturesKey};
export type {FramebufferFormat, FramebufferOptions, FramebufferPassOptions, FramebufferTextures};
