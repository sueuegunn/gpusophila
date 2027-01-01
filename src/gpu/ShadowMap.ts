import {Matrix4, Vector3} from 'mathue';
import type {DirectionalLight} from '../light/DirectionalLight.ts';
import {fail} from '../log.ts';
import type {Gpu} from './Gpu.ts';

type ShadowMapOptions = {
  /** Pixels of each side. Twice the size makes shadows twice as fine, for 4 times the pixels. 2048 by default. */
  readonly size?: number;
};

type ShadowPassOptions = {
  readonly target: ShadowMap;
  readonly light: DirectionalLight;
  /** Shadows appear around this point of the world */
  readonly center: Vector3;
  /** Distance from the center that shadows reach. The smaller it is, the finer they are. */
  readonly radius: number;
};

const SHADOW_FORMAT: GPUTextureFormat = 'depth32float';

/** How far along the light things are included, in radii. What is far toward the sun also casts shadows. */
const DEPTH_RADII = 10;

const ORIGIN = Vector3.zero();
const UP = new Vector3(0, 1, 0);
const view = Matrix4.identity();

/** Writes the direction whose length is 1 */
const writeDirection = (out: Vector3, {direction: {x, y, z}}: DirectionalLight): void => {
  const length = Math.hypot(x, y, z);
  if (!(length > 0 && length < Infinity)) {
    fail('DirectionalLight: direction has no length (or is not a number). To turn the light off, set intensity to 0.');
  }
  out.set(x / length, y / length, z / length);
};

/**
 * Depth seen from the sun. Every renderer writes to it and reads it in the same way, \
 * so things cast shadows on each other even if different renderers draw them.
 */
class ShadowMap {
  readonly size: number;
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly textureView: GPUTextureView;
  /** @internal From the world to the clip space of the sun, when this was last drawn */
  readonly viewProjection: Matrix4;
  /** @internal Direction of the light when this was last drawn */
  readonly direction: Vector3;

  private readonly texture: GPUTexture;
  private _radius: number;
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, {size = 2048}: ShadowMapOptions = {}) {
    const {device} = gpu;
    const {maxTextureDimension2D} = device.limits;
    if (!(Number.isInteger(size) && size > 0 && size <= maxTextureDimension2D)) {
      fail(`createShadowMap(): size is ${size}, but it must be a whole number from 1 to ${maxTextureDimension2D}.`);
    }
    this.gpu = gpu;
    this.size = size;
    this.texture = device.createTexture({
      label: 'gpusophila shadow map',
      size: {width: size, height: size},
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.textureView = this.texture.createView();
    this.viewProjection = Matrix4.identity();
    this.direction = Vector3.zero();
    this._radius = 0;
    this._isDisposed = false;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /** @internal */
  get hasPicture(): boolean {
    return this._radius > 0;
  }

  /** @internal Length of a pixel in the world */
  get pixelLength(): number {
    return 2 * this._radius / this.size;
  }

  /** @internal Decides what the next picture covers */
  look({light, center, radius}: ShadowPassOptions): void {
    if (!(radius > 0 && radius < Infinity)) {
      fail(`beginShadowPass(): radius is ${radius}, but it must be more than 0.`);
    }
    if (!Number.isFinite(center.x + center.y + center.z)) {
      fail('beginShadowPass(): center has a value that is not a number.');
    }
    writeDirection(this.direction, light);
    this._radius = radius;

    view.setIdentity().lookAt(ORIGIN, this.direction, UP);
    const {elements: e} = view;
    const toView = (row: number): number => e[row] * center.x + e[row + 4] * center.y + e[row + 8] * center.z;
    // moves by whole pixels, or the edges of shadows would flicker while the center moves
    const snap = (value: number): number => Math.round(value / this.pixelLength) * this.pixelLength;
    const x = snap(toView(0));
    const y = snap(toView(1));
    const distance = -toView(2);
    const depth = radius * DEPTH_RADII;
    this.viewProjection
      .orthographic(x - radius, x + radius, y - radius, y + radius, distance - depth, distance + depth, {depthZeroToOne: true})
      .multiply(view);
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.gpu.hasFrame) {
      fail('ShadowMap.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    this._isDisposed = true;
    this.gpu.forgetTarget(this);
    this.texture.destroy();
  }
}

export {SHADOW_FORMAT, ShadowMap, writeDirection};
export type {ShadowMapOptions, ShadowPassOptions};
