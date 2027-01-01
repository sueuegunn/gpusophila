import type {AssetBuffer, AssetPack} from '../asset/AssetPack.ts';
import {GpuTextures} from './GpuTextures.ts';
import {alignUp} from './struct.ts';

/** Ledger of the GPU resources made from assets. There is one for each asset, however many instances there are. */
class GpuResources {
  private readonly device: GPUDevice;
  readonly textures: GpuTextures;
  private readonly buffers: Map<AssetBuffer, GPUBuffer>;
  private readonly released: WeakSet<AssetPack>;
  /** Released, but may still be used by the frame in progress */
  private readonly retired: (GPUBuffer | GPUTexture)[];

  constructor(device: GPUDevice) {
    this.device = device;
    this.textures = new GpuTextures(device);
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
    for (const {positions, normals, uvs, skinning, indices, material} of pack.primitives) {
      for (const asset of [positions, normals, uvs, indices.buffer, ...(skinning ? [skinning.joints, skinning.weights] : [])]) {
        this.retire(this.buffers.get(asset));
        this.buffers.delete(asset);
      }
      if (material.baseColorTexture) {
        this.retire(this.textures.remove(material.baseColorTexture));
      }
    }
  }

  private retire(resource: GPUBuffer | GPUTexture | undefined): void {
    if (resource) {
      this.retired.push(resource);
    }
  }

  /** Must be called only while no frame is in progress */
  destroyRetired(): void {
    for (const resource of this.retired) {
      resource.destroy();
    }
    this.retired.length = 0;
  }

  dispose(): void {
    this.retired.push(...this.buffers.values());
    this.buffers.clear();
    this.textures.dispose();
    this.destroyRetired();
  }
}

export {GpuResources};
