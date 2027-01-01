import {BLUR_WGSL, OCCLUSION_WGSL, OcclusionStruct} from './occlusionWgsl.ts';

/** Of how open each place is, and its depth */
const RAW_FORMAT: GPUTextureFormat = 'rg32float';
/** Of the ratio of the ambient light that reaches each pixel */
const RESULT_FORMAT: GPUTextureFormat = 'r8unorm';

/** One of the steps that draw over a whole texture */
type Step = {
  readonly layout: GPUBindGroupLayout;
  readonly pipeline: GPURenderPipeline;
};

const createStep = (device: GPUDevice, label: string, code: string, format: GPUTextureFormat, hasRaw: boolean): Step => {
  const visibility = GPUShaderStage.FRAGMENT;
  const entries: GPUBindGroupLayoutEntry[] = [
    {binding: 0, visibility, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: OcclusionStruct.byteSize}},
    {binding: 1, visibility, texture: {sampleType: 'depth'}},
  ];
  if (hasRaw) {
    entries.push({binding: 2, visibility, texture: {sampleType: 'unfilterable-float'}});
  }
  const layout = device.createBindGroupLayout({label, entries});
  const module = device.createShaderModule({label, code});
  const pipeline = device.createRenderPipeline({
    label,
    layout: device.createPipelineLayout({label, bindGroupLayouts: [layout]}),
    vertex: {module},
    fragment: {module, targets: [{format}]},
  });
  return {layout, pipeline};
};

/** What every AmbientOcclusion of a Gpu shares */
class OcclusionPipelines {
  readonly raw: Step;
  readonly blur: Step;

  constructor(device: GPUDevice) {
    this.raw = createStep(device, 'gpusophila occlusion', OCCLUSION_WGSL, RAW_FORMAT, false);
    this.blur = createStep(device, 'gpusophila occlusion blur', BLUR_WGSL, RESULT_FORMAT, true);
  }
}

export {OcclusionPipelines, RAW_FORMAT, RESULT_FORMAT};
