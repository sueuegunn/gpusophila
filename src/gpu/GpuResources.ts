import type {AssetBuffer, AssetPack} from '../asset/AssetPack.ts';
import {alignUp} from './struct.ts';

/** Ledger of the GPU resources made from assets. There is one for each asset, however many instances there are. */
class GpuResources {
  private readonly device: GPUDevice;
  private readonly buffers: Map<AssetBuffer, GPUBuffer>;
  private readonly released: WeakSet<AssetPack>;
  /** Released, but may still be used by the frame in progress */
  private readonly retired: GPUBuffer[];

  constructor(device: GPUDevice) {
    this.device = device;
    this.buffers = new Map();
    this.released = new WeakSet();
    this.retired = [];
  }

  getBuffer(asset: AssetBuffer): GPUBuffer {
    const existing = this.buffers.get(asset);
    if (existing) {
      return existing;
    }

    const {data} = asset;
    const buffer = this.device.createBuffer({
      label: 'gpusophila asset',
      size: alignUp(data.byteLength, 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    new Uint8Array(buffer.getMappedRange()).set(data);
    buffer.unmap();
    this.buffers.set(asset, buffer);
    return buffer;
  }

  isReleased(pack: AssetPack): boolean {
    return this.released.has(pack);
  }

  release(pack: AssetPack): void {
    this.released.add(pack);
    for (const asset of pack.buffers) {
      const buffer = this.buffers.get(asset);
      if (buffer) {
        this.retired.push(buffer);
        this.buffers.delete(asset);
      }
    }
  }

  /** Must be called only while no frame is in progress */
  destroyRetired(): void {
    for (const buffer of this.retired) {
      buffer.destroy();
    }
    this.retired.length = 0;
  }

  dispose(): void {
    this.retired.push(...this.buffers.values());
    this.buffers.clear();
    this.destroyRetired();
  }
}

export {GpuResources};
