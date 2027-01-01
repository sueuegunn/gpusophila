import {FrameArena} from './FrameArena.ts';
import {InstanceStruct} from './InstanceStruct.ts';
import {PASS_BYTE_STRIDE, PassStruct} from './Pass.ts';

const PASSES_PER_CHUNK = 16;
const INSTANCES_PER_CHUNK = 1024;

const createLayout = (device: GPUDevice, label: string, buffer: GPUBufferBindingLayout): GPUBindGroupLayout => {
  const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  return device.createBindGroupLayout({label, entries: [{binding: 0, visibility, buffer}]});
};

/** Bind group 0: the camera and the light of a pass */
const createPassArena = (device: GPUDevice): FrameArena => {
  const label = 'gpusophila pass';
  return new FrameArena(device, {
    label,
    usage: GPUBufferUsage.UNIFORM,
    layout: createLayout(device, label, {
      type: 'uniform',
      hasDynamicOffset: true,
      minBindingSize: PassStruct.byteSize,
    }),
    byteStride: PASS_BYTE_STRIDE,
    bindingSize: PassStruct.byteSize,
    slotsPerChunk: PASSES_PER_CHUNK,
  });
};

/** Bind group 1: the records of individuals */
const createInstanceArena = (device: GPUDevice): FrameArena => {
  const label = 'gpusophila instances';
  return new FrameArena(device, {
    label,
    usage: GPUBufferUsage.STORAGE,
    layout: createLayout(device, label, {
      type: 'read-only-storage',
      minBindingSize: InstanceStruct.byteSize,
    }),
    byteStride: InstanceStruct.byteSize,
    slotsPerChunk: INSTANCES_PER_CHUNK,
  });
};

export {createInstanceArena, createPassArena};
