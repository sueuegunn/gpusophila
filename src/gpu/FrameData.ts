import {ArenaBindGroups} from './ArenaBindGroups.ts';
import {FrameArena} from './FrameArena.ts';
import {InstanceStruct} from './InstanceStruct.ts';
import {PASS_BYTE_STRIDE, PassStruct} from './Pass.ts';
import {PassBindGroups} from './PassBindGroups.ts';
import {UNIFORM_BYTE_STRIDE} from './UniformBindGroups.ts';

const PASSES_PER_CHUNK = 16;
const INSTANCES_PER_CHUNK = 1024;
const BONES_PER_CHUNK = 8192;
const UNIFORMS_PER_CHUNK = 64;
const MATRIX_BYTES = 64;

const createLayout = (device: GPUDevice, label: string, buffers: readonly GPUBufferBindingLayout[]): GPUBindGroupLayout => {
  const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  return device.createBindGroupLayout({label, entries: buffers.map((buffer, binding) => ({binding, visibility, buffer}))});
};

const createPasses = (device: GPUDevice): FrameArena => new FrameArena(device, {
  label: 'gpusophila pass',
  usage: GPUBufferUsage.UNIFORM,
  byteStride: PASS_BYTE_STRIDE,
  bindingSize: PassStruct.byteSize,
  slotsPerChunk: PASSES_PER_CHUNK,
});

const createStorage = (device: GPUDevice, label: string, byteStride: number, slotsPerChunk: number): FrameArena => {
  return new FrameArena(device, {label, usage: GPUBufferUsage.STORAGE, byteStride, slotsPerChunk});
};

const INSTANCE_LAYOUT: GPUBufferBindingLayout = {type: 'read-only-storage', minBindingSize: InstanceStruct.byteSize};
const BONE_LAYOUT: GPUBufferBindingLayout = {type: 'read-only-storage', minBindingSize: MATRIX_BYTES};

/** Everything that is written again in every frame */
class FrameData {
  readonly passes: FrameArena;
  readonly instances: FrameArena;
  /** Uniforms of custom shaders */
  readonly uniforms: FrameArena;
  /** One matrix for each joint */
  readonly bones: FrameArena;

  readonly passBindGroups: PassBindGroups;
  /** Bind group 1: the records of individuals */
  readonly instanceBindGroups: ArenaBindGroups;
  /** Bind group 1 of meshes that have a skin: the records, and the bones */
  readonly skinnedBindGroups: ArenaBindGroups;

  constructor(device: GPUDevice) {
    this.passes = createPasses(device);
    this.instances = createStorage(device, 'gpusophila instances', InstanceStruct.byteSize, INSTANCES_PER_CHUNK);
    this.uniforms = new FrameArena(device, {
      label: 'gpusophila uniforms',
      usage: GPUBufferUsage.UNIFORM,
      byteStride: UNIFORM_BYTE_STRIDE,
      slotsPerChunk: UNIFORMS_PER_CHUNK,
    });
    this.bones = createStorage(device, 'gpusophila bones', MATRIX_BYTES, BONES_PER_CHUNK);

    const {passes, instances, bones} = this;
    this.passBindGroups = new PassBindGroups(device, passes);
    this.instanceBindGroups = new ArenaBindGroups(
      device, createLayout(device, 'gpusophila instances', [INSTANCE_LAYOUT]), [instances],
    );
    this.skinnedBindGroups = new ArenaBindGroups(
      device, createLayout(device, 'gpusophila skinned instances', [INSTANCE_LAYOUT, BONE_LAYOUT]), [instances, bones],
    );
  }

  flush(): void {
    this.passes.flush();
    this.instances.flush();
    this.uniforms.flush();
    this.bones.flush();
  }

  reset(): void {
    this.passes.reset();
    this.instances.reset();
    this.uniforms.reset();
    this.bones.reset();
  }

  dispose(): void {
    this.passes.dispose();
    this.passBindGroups.dispose();
    this.instances.dispose();
    this.uniforms.dispose();
    this.bones.dispose();
  }
}

export {FrameData};
