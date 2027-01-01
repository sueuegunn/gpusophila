import type {AssetMaterial} from '../asset/AssetPack.ts';
import type {ArenaBindGroups} from '../gpu/ArenaBindGroups.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass, PassFormat} from '../gpu/Pass.ts';
import {STANDARD_WGSL} from './standardWgsl.ts';

const LABEL = 'gpusophila standard';
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;

/** In the order of shaderLocation: position, normal, uv, joints and weights */
const VERTEX_BUFFERS: GPUVertexBufferLayout[] = ([
  [3, 'float32x3'], [3, 'float32x3'], [2, 'float32x2'], [4, 'float32x4'], [4, 'float32x4'],
] as const)
  .map(([floats, format], shaderLocation) => ({
    arrayStride: floats * FLOAT_BYTES,
    attributes: [{shaderLocation, format, offset: 0}],
  }));

const BLEND: GPUBlendState = {
  color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha'},
  alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'},
};

/** Number of the buffers that a mesh without a skin has */
const UNSKINNED_BUFFER_COUNT = 3;

/** A number, because building a string for each draw allocates memory */
const getVariant = ({alphaMode, doubleSided}: AssetMaterial, isMirrored: boolean, isSkinned: boolean): number => {
  const alpha = alphaMode === 'opaque' ? 0 : alphaMode === 'mask' ? 1 : 2;
  return alpha * 8 + (isSkinned ? 4 : 0) + (doubleSided ? 2 : 0) + (isMirrored ? 1 : 0);
};

const createFragment = (
  module: GPUShaderModule,
  {color, colorMode}: PassFormat,
  {alphaMode}: AssetMaterial,
): GPUFragmentState | undefined => {
  const constants = {IS_OPAQUE: alphaMode === 'opaque' ? 1 : 0, IS_MASK: alphaMode === 'mask' ? 1 : 0};
  if (!color) {
    // the depth of a shadow is written without a fragment shader, unless it cuts something out
    return alphaMode === 'mask' ? {module, entryPoint: 'shadowFragmentMain', constants, targets: []} : undefined;
  }
  return {
    module,
    entryPoint: 'fragmentMain',
    constants: {...constants, ...getFragmentConstants(colorMode)},
    targets: [{format: color, blend: alphaMode === 'blend' ? BLEND : undefined}],
  };
};

/** Pipelines of StandardRenderer, each of which is created when it is first needed */
class StandardPipelines {
  private readonly gpu: Gpu;
  /** pass format -> variant -> pipeline */
  private readonly pipelines: Map<string, Map<number, GPURenderPipeline>>;
  private readonly layout: GPUPipelineLayout;
  private readonly skinnedLayout: GPUPipelineLayout;
  private module: GPUShaderModule | null;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.pipelines = new Map();
    this.module = null;
    const {instanceBindGroups, skinnedBindGroups} = gpu.frameData;
    this.layout = this.createLayout(instanceBindGroups);
    this.skinnedLayout = this.createLayout(skinnedBindGroups);
  }

  get(pass: Pass, material: AssetMaterial, isMirrored: boolean, isSkinned: boolean): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }
    const variant = getVariant(material, isMirrored, isSkinned);
    let pipeline = pipelines.get(variant);
    if (!pipeline) {
      pipeline = this.create(pass, material, isMirrored, isSkinned);
      pipelines.set(variant, pipeline);
    }
    return pipeline;
  }

  private create(
    pass: Pass,
    material: AssetMaterial,
    isMirrored: boolean,
    isSkinned: boolean,
  ): GPURenderPipeline {
    const {alphaMode, doubleSided} = material;
    const {device} = this.gpu;
    this.module ??= device.createShaderModule({label: LABEL, code: STANDARD_WGSL});
    const {module} = this;
    return device.createRenderPipeline({
      label: `${LABEL} ${alphaMode}`,
      layout: isSkinned ? this.skinnedLayout : this.layout,
      vertex: {
        module,
        entryPoint: isSkinned ? 'skinnedVertexMain' : 'vertexMain',
        buffers: isSkinned ? VERTEX_BUFFERS : VERTEX_BUFFERS.slice(0, UNSKINNED_BUFFER_COUNT),
      },
      fragment: createFragment(module, pass.format, material),
      primitive: {
        topology: 'triangle-list',
        cullMode: doubleSided ? 'none' : 'back',
        // mirroring turns the front of a triangle clockwise
        frontFace: isMirrored ? 'cw' : 'ccw',
      },
      // what is behind a transparent surface must not be hidden by it
      depthStencil: {format: pass.format.depth, depthWriteEnabled: alphaMode !== 'blend', depthCompare: 'less'},
      multisample: {count: pass.format.samples},
    });
  }

  private createLayout(instances: ArenaBindGroups): GPUPipelineLayout {
    const {device, frameData, resources} = this.gpu;
    return device.createPipelineLayout({
      label: LABEL,
      bindGroupLayouts: [frameData.passBindGroups.layout, instances.layout, resources.textures.layout],
    });
  }

  clear(): void {
    this.pipelines.clear();
    this.module = null;
  }
}

export {StandardPipelines};
