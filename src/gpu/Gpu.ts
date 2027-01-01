import type {AssetPack} from '../asset/AssetPack.ts';
import {fail, warn} from '../log.ts';
import {AmbientOcclusion} from './AmbientOcclusion.ts';
import {CanvasTarget, type CanvasTargetOptions} from './CanvasTarget.ts';
import {Frame} from './Frame.ts';
import {FrameData} from './FrameData.ts';
import {Framebuffer, type FramebufferOptions, type FramebufferTextures} from './Framebuffer.ts';
import {GpuResources} from './GpuResources.ts';
import {OcclusionPipelines} from './OcclusionPipelines.ts';
import {RegionClearer} from './RegionClearer.ts';
import {ShadowMap, type ShadowMapOptions} from './ShadowMap.ts';
import {StorageBuffer, type StorageBufferOptions, type StorageFields} from './StorageBuffer.ts';

type GpuOptions = {
  /** Called once if the device is lost by accident. Nothing is drawn after that. */
  readonly onLost?: (info: GPUDeviceLostInfo) => void;
};

type GpuRequestOptions = GpuOptions & {
  readonly powerPreference?: GPUPowerPreference;
};

/** What is freed together with the Gpu */
type Owned = AmbientOcclusion | CanvasTarget | Framebuffer | ShadowMap | StorageBuffer;

/** Everything that belongs to one GPUDevice. Each Gpu is independent and shares nothing with others. */
class Gpu {
  readonly device: GPUDevice;
  /** @internal */
  readonly frameData: FrameData;
  /** @internal */
  readonly resources: GpuResources;
  /** @internal */
  readonly regionClearer: RegionClearer;

  private _occlusionPipelines: OcclusionPipelines | null;
  private readonly ownsDevice: boolean;
  private readonly owned: Set<Owned>;
  private frame: Frame | null;
  private _isLost: boolean;
  private _isDisposed: boolean;

  private constructor(device: GPUDevice, ownsDevice: boolean, {onLost}: GpuOptions) {
    this.device = device;
    this.ownsDevice = ownsDevice;
    this.owned = new Set();
    this._occlusionPipelines = null;
    this.frame = null;
    this._isLost = false;
    this._isDisposed = false;

    this.frameData = new FrameData(device);
    this.resources = new GpuResources(device);
    this.regionClearer = new RegionClearer(device, this.frameData.passBindGroups.layout);

    void this.watchLoss(onLost);
  }

  /** Uses a device that you prepared. `dispose()` does not destroy it. */
  static create(device: GPUDevice, options: GpuOptions = {}): Gpu {
    return new Gpu(device, false, options);
  }

  /** Requests a device. Returns `null` with a warning if WebGPU is not available. */
  static async request(options: GpuRequestOptions = {}): Promise<Gpu | null> {
    // the type says it always exists, but it does not in some browsers and insecure pages
    const webgpu = globalThis.navigator?.gpu as globalThis.GPU | undefined;
    if (!webgpu) {
      warn('WebGPU is not available in this environment. A page must be served from https or localhost.');
      return null;
    }

    try {
      const {powerPreference} = options;
      const adapter = await webgpu.requestAdapter(powerPreference ? {powerPreference} : {});
      if (!adapter) {
        warn('no GPU adapter was found.');
        return null;
      }
      return new Gpu(await adapter.requestDevice({label: 'gpusophila'}), true, options);
    } catch (error) {
      warn(`could not get a GPU device. ${error}`);
      return null;
    }
  }

  get isLost(): boolean {
    return this._isLost;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /**
   * Keeps textures sharp on surfaces seen from the side, such as the ground. \
   * From 1 (off, the default) to 16, and more is slower. Applies to the draws after the change.
   */
  get maxAnisotropy(): number {
    return this.resources.textures.maxAnisotropy;
  }

  set maxAnisotropy(value: number) {
    if (!(Number.isInteger(value) && value >= 1 && value <= 16)) {
      fail(`gpu.maxAnisotropy is ${value}, but it must be a whole number from 1 to 16.`);
    }
    this.resources.textures.maxAnisotropy = value;
  }

  /** @internal Created only if it is used, because it compiles shaders */
  get occlusionPipelines(): OcclusionPipelines {
    this._occlusionPipelines ??= new OcclusionPipelines(this.device);
    return this._occlusionPipelines;
  }

  /** @internal */
  get hasFrame(): boolean {
    return this.frame !== null;
  }

  createCanvasTarget(canvas: HTMLCanvasElement | OffscreenCanvas, options?: CanvasTargetOptions): CanvasTarget {
    this.assertUsable('createCanvasTarget()');
    const target = new CanvasTarget(this, canvas, options);
    this.owned.add(target);
    return target;
  }

  /** Creates a target of `frame.beginShadowPass()` */
  createShadowMap(options?: ShadowMapOptions): ShadowMap {
    this.assertUsable('createShadowMap()');
    const target = new ShadowMap(this, options);
    this.owned.add(target);
    return target;
  }

  /** Creates a target of `frame.beginDepthPass()`, which always has the same size as the canvas */
  createAmbientOcclusion(screen: CanvasTarget): AmbientOcclusion {
    this.assertUsable('createAmbientOcclusion()');
    const occlusion = new AmbientOcclusion(this, screen);
    this.owned.add(occlusion);
    return occlusion;
  }

  /** Creates textures that `frame.beginFramebufferPass()` draws to, and that shaders read */
  createFramebuffer<const Textures extends FramebufferTextures>(options: FramebufferOptions<Textures>): Framebuffer<Textures> {
    this.assertUsable('createFramebuffer()');
    const framebuffer = new Framebuffer(this, options);
    this.owned.add(framebuffer);
    return framebuffer;
  }

  /** Creates memory of the GPU for shaders. Its contents can not be read from the CPU. */
  createStorageBuffer<const Fields extends StorageFields>(options: StorageBufferOptions<Fields>): StorageBuffer<Fields> {
    this.assertUsable('createStorageBuffer()');
    const buffer = new StorageBuffer(this, options);
    this.owned.add(buffer);
    return buffer;
  }

  beginFrame(): Frame {
    this.assertUsable('beginFrame()');
    if (this.frame) {
      // discards it, so that one mistake does not stop every frame after it
      this.frame.abandon();
      this.finishFrame(null);
      fail('beginFrame(): the previous frame was not submitted, and it was discarded. Call frame.submit() at the end of every frame.');
    }
    this.frame = new Frame(this);
    return this.frame;
  }

  /**
   * Frees the GPU resources of the pack. \
   * This is safe in the middle of a frame, because they are destroyed after it is submitted.
   */
  release(pack: AssetPack): void {
    this.assertUsable('release()');
    this.resources.release(pack);
    if (!this.frame) {
      this.resources.destroyRetired();
    }
  }

  /** Frees everything that belongs to this */
  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.frame) {
      fail('gpu.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    for (const resource of this.owned) {
      resource.dispose();
    }
    this._isDisposed = true;
    this.resources.dispose();
    this.frameData.dispose();
    if (this.ownsDevice) {
      this.device.destroy();
    }
  }

  /** @internal */
  forget(resource: Owned): void {
    this.owned.delete(resource);
  }

  /** @internal Sends the commands, or discards the frame if `null` */
  finishFrame(encoder: GPUCommandEncoder | null): void {
    if (encoder && !this._isLost) {
      this.frameData.flush();
      this.device.queue.submit([encoder.finish()]);
    }
    this.frameData.reset();
    this.resources.destroyRetired();
    this.frame = null;
  }

  private async watchLoss(onLost: GpuOptions['onLost']): Promise<void> {
    const info = await this.device.lost;
    this._isLost = true;
    // lost on purpose
    if (this._isDisposed || info.reason === 'destroyed') {
      return;
    }
    warn(`the GPU device was lost, and nothing is drawn from now on. ${info.message}`);
    onLost?.(info);
  }

  private assertUsable(name: string): void {
    if (this._isDisposed) {
      fail(`${name}: the Gpu has already been disposed.`);
    }
  }
}

export {Gpu};
export type {GpuOptions, GpuRequestOptions};
