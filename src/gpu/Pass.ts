import {Matrix4} from 'mathue';
import type {Camera} from '../camera/Camera.ts';
import {Color} from '../Color.ts';
import type {DirectionalLight} from '../light/DirectionalLight.ts';
import {fail} from '../log.ts';
import type {CanvasTarget} from './CanvasTarget.ts';
import {writeColor, type ColorMode} from './colorMode.ts';
import type {Frame} from './Frame.ts';
import {alignUp, defineStruct} from './struct.ts';
import type {Viewport} from './Viewport.ts';

type PassOptions = {
  readonly target: CanvasTarget;
  readonly camera: Camera;
  readonly light: DirectionalLight;
  /** Light that reaches every face equally. Weak white by default. */
  readonly ambient?: Color;
  /** Fills the viewport before drawing. Without this, the pass is drawn over what the frame has drawn. */
  readonly clear?: Color;
  /** The whole target by default */
  readonly viewport?: Viewport;
  /** `linear` by default */
  readonly colorMode?: ColorMode;
};

const PassStruct = defineStruct('PassUniforms', {
  viewProjection: 'mat4x4f',
  lightDirection: 'vec4f',
  lightColor: 'vec4f',
  ambient: 'vec4f',
  clearColor: 'vec4f',
});

// the largest minUniformBufferOffsetAlignment that WebGPU allows
const PASS_BYTE_STRIDE = alignUp(PassStruct.byteSize, 256);

const DEFAULT_AMBIENT = Color.linear(0.1, 0.1, 0.1);
const BLACK = Color.linear(0, 0, 0);

const viewProjection = Matrix4.identity();

const writePassUniforms = (out: Float32Array, options: PassOptions, aspect: number, mode: ColorMode): void => {
  const {camera, light, ambient = DEFAULT_AMBIENT, clear = BLACK} = options;
  const {offsets} = PassStruct;
  camera.writeViewProjection(aspect, viewProjection);
  out.set(viewProjection.elements, offsets.viewProjection);

  const {direction: {x, y, z}, color, intensity} = light;
  const length = Math.hypot(x, y, z);
  if (!(length > 0)) {
    fail('DirectionalLight: direction has no length (or is not a number). To turn the light off, set intensity to 0.');
  }
  out[offsets.lightDirection] = x / length;
  out[offsets.lightDirection + 1] = y / length;
  out[offsets.lightDirection + 2] = z / length;
  out[offsets.lightDirection + 3] = 0;
  writeColor(out, offsets.lightColor, color, mode, intensity);
  writeColor(out, offsets.ambient, ambient, mode);
  writeColor(out, offsets.clearColor, clear, mode);
};

/** Drawings that share a target, a camera and a light */
class Pass {
  readonly colorMode: ColorMode;
  /** @internal */
  readonly frame: Frame;
  /** @internal `null` if the device was lost, and then nothing is drawn */
  readonly encoder: GPURenderPassEncoder | null;
  /** @internal */
  readonly colorFormat: GPUTextureFormat;
  /** @internal */
  readonly samples: number;
  /** @internal Pipelines with the same key fit this pass */
  readonly formatKey: string;

  private _isEnded: boolean;

  /** @internal */
  constructor(frame: Frame, encoder: GPURenderPassEncoder | null, target: CanvasTarget, colorMode: ColorMode) {
    this.frame = frame;
    this.encoder = encoder;
    this.colorMode = colorMode;
    this.colorFormat = target.getFormat(colorMode);
    this.samples = target.samples;
    this.formatKey = `${this.colorFormat}|${this.samples}|${colorMode}`;
    this._isEnded = false;
  }

  get isEnded(): boolean {
    return this._isEnded;
  }

  end(): void {
    if (this._isEnded) {
      fail('pass.end(): the pass has already ended.');
    }
    this._isEnded = true;
    this.encoder?.end();
  }
}

export {Pass, PASS_BYTE_STRIDE, PassStruct, writePassUniforms};
export type {PassOptions};
