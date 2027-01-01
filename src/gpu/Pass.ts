import {Matrix4, Vector3} from 'mathue';
import type {Camera} from '../camera/Camera.ts';
import {Color} from '../Color.ts';
import type {DirectionalLight} from '../light/DirectionalLight.ts';
import {fail} from '../log.ts';
import type {AmbientOcclusion, DepthPassOptions} from './AmbientOcclusion.ts';
import type {CanvasTarget} from './CanvasTarget.ts';
import {writeColor, type ColorMode} from './colorMode.ts';
import type {Framebuffer, PictureFramebuffer} from './Framebuffer.ts';
import type {Frame} from './Frame.ts';
import {writeDirection, type ShadowMap} from './ShadowMap.ts';
import {UNIFORM_BYTE_STRIDE, alignUp, defineStruct} from './struct.ts';
import type {Viewport} from './Viewport.ts';

type PassOptions = {
  /** A canvas, or a framebuffer that has only one texture, whose format is `rgba16float` */
  readonly target: CanvasTarget | PictureFramebuffer;
  readonly camera: Camera;
  readonly light: DirectionalLight;
  /** Blocks the light with what was drawn to this by `frame.beginShadowPass()`. Nothing has a shadow by default. */
  readonly shadow?: ShadowMap;
  /**
   * How many places of the shadow map are read for each pixel. More makes the edges softer and the GPU slower. \
   * 1 gives the sharpest edges. 9 by default.
   */
  readonly shadowSamples?: 1 | 9 | 25;
  /**
   * Darkens the ambient light in corners, by what was drawn to this by `frame.beginDepthPass()`. \
   * Nothing is darkened by default.
   */
  readonly occlusion?: AmbientOcclusion;
  /** Light that reaches every face equally. Weak white by default. */
  readonly ambient?: Color;
  /** Fills the viewport before drawing. Without this, the pass is drawn over what the frame has drawn. */
  readonly clear?: Color;
  /** The whole target by default */
  readonly viewport?: Viewport;
  /** `linear` by default */
  readonly colorMode?: ColorMode;
};

type Size = {readonly width: number; readonly height: number};

const PassStruct = defineStruct('gs_internal_Pass', {
  // of the sun in a shadow pass, so that the same vertex shader draws both
  viewProjection: 'mat4x4f',
  shadowViewProjection: 'mat4x4f',
  // The camera in homogeneous coordinates, whose w is 0 if it looks at everything from one direction.
  // Made from viewProjection, so that a Camera does not have to tell where it is.
  eye: 'vec4f',
  lightDirection: 'vec4f',
  lightColor: 'vec4f',
  ambient: 'vec4f',
  clearColor: 'vec4f',
  // pixels of what the pass draws to
  targetSize: 'vec2f',
  // 1 or 0
  hasOcclusion: 'f32',
  // pixels of each side, or 0 if there are no shadows
  shadowSize: 'f32',
  // in the world
  shadowPixelLength: 'f32',
  // how many pixels around are also read, in each direction
  shadowReach: 'f32',
});

const PASS_BYTE_STRIDE = alignUp(PassStruct.byteSize, UNIFORM_BYTE_STRIDE);

const DEFAULT_AMBIENT = Color.linear(0.1, 0.1, 0.1);
const BLACK = Color.linear(0, 0, 0);

const viewProjection = Matrix4.identity();
const inverse = Matrix4.identity();
const direction = Vector3.zero();

/** Reach for each number of samples, which make a square */
const SHADOW_REACHES: Readonly<Record<number, number>> = {1: 0, 9: 1, 25: 2};

const writeShadow = (out: Float32Array, {shadow, shadowSamples = 9}: Pick<PassOptions, 'shadow' | 'shadowSamples'>): void => {
  const {offsets} = PassStruct;
  if (!shadow) {
    out[offsets.shadowSize] = 0;
    return;
  }
  if (!shadow.hasPicture) {
    fail('beginPass(): nothing was drawn to the shadow map. Draw to it with frame.beginShadowPass() before this pass.');
  }
  const {x, y, z} = shadow.direction;
  if (Math.hypot(x - direction.x, y - direction.y, z - direction.z) > 1e-6) {
    fail('beginPass(): the light has another direction than when the shadow map was drawn. Draw the shadow map again with the same light.');
  }
  out.set(shadow.viewProjection.elements, offsets.shadowViewProjection);
  out[offsets.shadowSize] = shadow.size;
  out[offsets.shadowPixelLength] = shadow.pixelLength;
  out[offsets.shadowReach] = SHADOW_REACHES[shadowSamples] ??
    fail(`beginPass(): shadowSamples is ${shadowSamples}, but it must be 1, 9 or 25.`);
};

const writeEye = (out: Float32Array, matrix: Matrix4): void => {
  // all lines of sight meet at the point that becomes (0, 0, -1, 0)
  const {elements} = inverse.copy(matrix).invert() ?? fail('beginPass(): the matrix of the camera can not be inverted.');
  for (let i = 0; i < 4; i++) {
    out[PassStruct.offsets.eye + i] = -elements[8 + i];
  }
};

const writePassUniforms = (
  out: Float32Array,
  options: Omit<PassOptions, 'target'>,
  {width, height}: Size,
  aspect: number,
  mode: ColorMode,
  checkCamera?: (viewProjection: Matrix4) => void,
): void => {
  const {camera, light, ambient = DEFAULT_AMBIENT, clear = BLACK} = options;
  const {offsets} = PassStruct;
  camera.writeViewProjection(aspect, viewProjection);
  out.set(viewProjection.elements, offsets.viewProjection);
  writeEye(out, viewProjection);
  checkCamera?.(viewProjection);

  writeDirection(direction, light);
  out.set(direction.elements, offsets.lightDirection);
  writeColor(out, offsets.lightColor, light.color, mode, light.intensity);
  writeColor(out, offsets.ambient, ambient, mode);
  writeColor(out, offsets.clearColor, clear, mode);
  out[offsets.targetSize] = width;
  out[offsets.targetSize + 1] = height;
  out[offsets.hasOcclusion] = options.occlusion ? 1 : 0;
  writeShadow(out, options);
};

const writeDepthPassUniforms = (out: Float32Array, options: DepthPassOptions, {width, height}: Size): void => {
  const {target, camera} = options;
  const {offsets} = PassStruct;
  out.fill(0);
  camera.writeViewProjection(width / height, viewProjection);
  target.look(viewProjection, options);
  out.set(target.reversed.elements, offsets.viewProjection);
  writeEye(out, viewProjection);
  out[offsets.targetSize] = width;
  out[offsets.targetSize + 1] = height;
};

const writeShadowPassUniforms = (out: Float32Array, target: ShadowMap): void => {
  const {offsets} = PassStruct;
  out.fill(0);
  out.set(target.viewProjection.elements, offsets.viewProjection);
  writeEye(out, target.viewProjection);
  out.set(target.direction.elements, offsets.lightDirection);
  out[offsets.targetSize] = out[offsets.targetSize + 1] = target.size;
};

/** What a pipeline must agree with */
type PassFormat = {
  /** `shadow` and `depth` have no colors. The depth of `depth` is reversed. */
  readonly kind: 'screen' | 'shadow' | 'depth' | 'framebuffer';
  /** `null` unless it is a screen, which may also be a framebuffer that keeps a picture */
  readonly color: GPUTextureFormat | null;
  readonly depth: GPUTextureFormat;
  readonly samples: number;
  readonly colorMode: ColorMode;
};

type PassParts = {
  readonly format: PassFormat;
  /** What the pass draws to, unless it is a canvas */
  readonly framebuffer?: Framebuffer;
  /** Called once after the last drawing */
  readonly onEnd?: () => void;
};

/** Drawings that share a target, a camera and a light */
class Pass {
  /** @internal */
  readonly frame: Frame;
  /** @internal `null` if the device was lost, and then nothing is drawn */
  readonly encoder: GPURenderPassEncoder | null;
  /** @internal */
  readonly format: PassFormat;
  /** @internal */
  readonly framebuffer: Framebuffer | null;
  /** @internal Pipelines with the same key fit this pass */
  readonly formatKey: string;

  private readonly onEnd: (() => void) | null;
  private _isEnded: boolean;

  /** @internal */
  constructor(frame: Frame, encoder: GPURenderPassEncoder | null, {format, framebuffer, onEnd}: PassParts) {
    this.frame = frame;
    this.encoder = encoder;
    this.format = format;
    this.framebuffer = framebuffer ?? null;
    this.formatKey = `${format.kind}|${format.color ?? framebuffer?.texturesKey}|${format.samples}|${format.colorMode}`;
    this.onEnd = onEnd ?? null;
    this._isEnded = false;
  }

  get colorMode(): ColorMode {
    return this.format.colorMode;
  }

  /** Whether this draws the depth seen from the light, and no colors */
  get isShadow(): boolean {
    return this.format.kind === 'shadow';
  }

  get isEnded(): boolean {
    return this._isEnded;
  }

  end(): void {
    if (this._isEnded) {
      fail('pass.end(): the pass has already ended.');
    }
    this._isEnded = true;
    if (this.encoder) {
      this.encoder.end();
      this.onEnd?.();
    }
  }
}

export {Pass, PASS_BYTE_STRIDE, PassStruct, writeDepthPassUniforms, writePassUniforms, writeShadowPassUniforms};
export type {PassFormat, PassOptions};
