import type {AssetPack} from '../asset/AssetPack.ts';
import {fail, warn} from '../log.ts';
import {CanvasTarget, type CanvasTargetOptions} from './CanvasTarget.ts';
import {Frame} from './Frame.ts';
import {FrameArena} from './FrameArena.ts';
import {GpuResources} from './GpuResources.ts';
import {InstanceStruct} from './InstanceStruct.ts';
import {PASS_BYTE_STRIDE, PassStruct} from './Pass.ts';
import {RegionClearer} from './RegionClearer.ts';

type GpuOptions = {
  /** Called once if the device is lost by accident. Nothing is drawn after that. */
  readonly onLost?: (info: GPUDeviceLostInfo) => void;
};

type GpuRequestOptions = GpuOptions & {
  readonly powerPreference?: GPUPowerPreference;
};

const PASSES_PER_CHUNK = 16;
const INSTANCES_PER_CHUNK = 1024;

/** Everything that belongs to one GPUDevice. Each Gpu is independent and shares nothing with others. */
class Gpu {
  readonly device: GPUDevice;
  /** @internal */
  readonly passLayout: GPUBindGroupLayout;
  /** @internal */
  readonly instanceLayout: GPUBindGroupLayout;
  /** @internal */
  readonly passArena: FrameArena;
  /** @internal */
  readonly instanceArena: FrameArena;
  /** @internal */
  readonly resources: GpuResources;
  /** @internal */
  readonly regionClearer: RegionClearer;

  private readonly ownsDevice: boolean;
  private readonly targets: Set<CanvasTarget>;
  private frame: Frame | null;
  private _isLost: boolean;
  private _isDisposed: boolean;

  private constructor(device: GPUDevice, ownsDevice: boolean, {onLost}: GpuOptions) {
    this.device = device;
    this.ownsDevice = ownsDevice;
    this.targets = new Set();
    this.frame = null;
    this._isLost = false;
    this._isDisposed = false;

    const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.passLayout = device.createBindGroupLayout({
      label: 'gpusophila pass',
      entries: [{
        binding: 0,
        visibility,
        buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: PassStruct.byteSize},
      }],
    });
    this.instanceLayout = device.createBindGroupLayout({
      label: 'gpusophila instances',
      entries: [{
        binding: 0,
        visibility,
        buffer: {type: 'read-only-storage', minBindingSize: InstanceStruct.byteSize},
      }],
    });
    this.passArena = new FrameArena(device, {
      label: 'gpusophila pass',
      usage: GPUBufferUsage.UNIFORM,
      layout: this.passLayout,
      byteStride: PASS_BYTE_STRIDE,
      bindingSize: PassStruct.byteSize,
      slotsPerChunk: PASSES_PER_CHUNK,
    });
    this.instanceArena = new FrameArena(device, {
      label: 'gpusophila instances',
      usage: GPUBufferUsage.STORAGE,
      layout: this.instanceLayout,
      byteStride: InstanceStruct.byteSize,
      slotsPerChunk: INSTANCES_PER_CHUNK,
    });
    this.resources = new GpuResources(device);
    this.regionClearer = new RegionClearer(device, this.passLayout);

    void device.lost.then((info) => {
      this._isLost = true;
      // lost on purpose
      if (this._isDisposed || info.reason === 'destroyed') {
        return;
      }
      warn(`the GPU device was lost, and nothing is drawn from now on. ${info.message}`);
      onLost?.(info);
    });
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

  /** @internal */
  get hasFrame(): boolean {
    return this.frame !== null;
  }

  createCanvasTarget(canvas: HTMLCanvasElement | OffscreenCanvas, options?: CanvasTargetOptions): CanvasTarget {
    this.assertUsable('createCanvasTarget()');
    const target = new CanvasTarget(this, canvas, options);
    this.targets.add(target);
    return target;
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
    for (const target of this.targets) {
      target.dispose();
    }
    this._isDisposed = true;
    this.resources.dispose();
    this.passArena.dispose();
    this.instanceArena.dispose();
    if (this.ownsDevice) {
      this.device.destroy();
    }
  }

  /** @internal */
  forgetTarget(target: CanvasTarget): void {
    this.targets.delete(target);
  }

  /** @internal Sends the commands, or discards the frame if `null` */
  finishFrame(encoder: GPUCommandEncoder | null): void {
    if (encoder && !this._isLost) {
      this.passArena.flush();
      this.instanceArena.flush();
      this.device.queue.submit([encoder.finish()]);
    }
    this.passArena.reset();
    this.instanceArena.reset();
    this.resources.destroyRetired();
    this.frame = null;
  }

  private assertUsable(name: string): void {
    if (this._isDisposed) {
      fail(`${name}: the Gpu has already been disposed.`);
    }
  }
}

export {Gpu};
export type {GpuOptions, GpuRequestOptions};
