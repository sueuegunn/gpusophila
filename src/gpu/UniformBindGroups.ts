import type {FrameArena} from './FrameArena.ts';
import {alignUp} from './struct.ts';

/** The largest minUniformBufferOffsetAlignment that WebGPU allows */
const UNIFORM_BYTE_STRIDE = 256;

/** Bind group 3: uniforms of one custom shader. The buffers are shared with other shaders. */
class UniformBindGroups {
  readonly layout: GPUBindGroupLayout;
  /** Dynamic offset of the last `allocate()`, reused to allocate no memory in the render loop */
  readonly offsets: [number];
  private readonly device: GPUDevice;
  private readonly arena: FrameArena;
  private readonly byteSize: number;
  private readonly slots: number;
  private readonly bindGroups: GPUBindGroup[];

  constructor(device: GPUDevice, arena: FrameArena, byteSize: number) {
    this.device = device;
    this.arena = arena;
    this.byteSize = byteSize;
    this.slots = alignUp(byteSize, UNIFORM_BYTE_STRIDE) / UNIFORM_BYTE_STRIDE;
    this.offsets = [0];
    this.bindGroups = [];
    this.layout = device.createBindGroupLayout({
      label: 'gpusophila uniforms',
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: byteSize},
      }],
    });
  }

  /** Returns where to write in the data of the arena, in bytes */
  allocate(): number {
    this.offsets[0] = this.arena.allocate(this.slots) * UNIFORM_BYTE_STRIDE;
    return this.offsets[0];
  }

  get(chunkIndex: number): GPUBindGroup {
    this.bindGroups[chunkIndex] ??= this.device.createBindGroup({
      label: 'gpusophila uniforms',
      layout: this.layout,
      entries: [{binding: 0, resource: {...this.arena.getBinding(chunkIndex), size: this.byteSize}}],
    });
    return this.bindGroups[chunkIndex];
  }
}

export {UNIFORM_BYTE_STRIDE, UniformBindGroups};
