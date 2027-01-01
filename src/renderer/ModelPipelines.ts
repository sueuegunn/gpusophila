import type {AlphaMode, AssetMaterial} from '../asset/AssetPack.ts';
import type {ArenaBindGroups} from '../gpu/ArenaBindGroups.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass, PassFormat} from '../gpu/Pass.ts';

type ModelShaderModule = {
  /** Name in messages */
  readonly name: string;
  readonly module: GPUShaderModule;
  /** Used instead of that of each material */
  readonly alphaMode?: AlphaMode;
  /** Layout of bind group 3 */
  readonly uniformLayout?: GPUBindGroupLayout;
};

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
const getVariant = ({doubleSided}: AssetMaterial, alphaMode: AlphaMode, isMirrored: boolean, isSkinned: boolean): number => {
  const alpha = alphaMode === 'opaque' ? 0 : alphaMode === 'mask' ? 1 : 2;
  return alpha * 8 + (isSkinned ? 4 : 0) + (doubleSided ? 2 : 0) + (isMirrored ? 1 : 0);
};

const createFragment = (
  module: GPUShaderModule,
  {color, colorMode}: PassFormat,
  alphaMode: AlphaMode,
): GPUFragmentState | undefined => {
  const constants = {gs_internal_IS_OPAQUE: alphaMode === 'opaque' ? 1 : 0, gs_internal_IS_MASK: alphaMode === 'mask' ? 1 : 0};
  if (!color) {
    // the depth of a shadow is written without a fragment shader, unless it cuts something out
    return alphaMode === 'mask' ? {module, entryPoint: 'gs_internal_shadowFragmentMain', constants, targets: []} : undefined;
  }
  return {
    module,
    entryPoint: 'gs_internal_fragmentMain',
    constants: {...constants, ...getFragmentConstants(colorMode)},
    targets: [{format: color, blend: alphaMode === 'blend' ? BLEND : undefined}],
  };
};

/** Pipelines of one shader that draws models, each of which is created when it is first needed */
class ModelPipelines {
  private readonly gpu: Gpu;
  private readonly shader: ModelShaderModule;
  /** pass format -> variant -> pipeline */
  private readonly pipelines: Map<string, Map<number, GPURenderPipeline>>;
  private readonly layout: GPUPipelineLayout;
  private readonly skinnedLayout: GPUPipelineLayout;

  constructor(gpu: Gpu, shader: ModelShaderModule) {
    this.gpu = gpu;
    this.shader = shader;
    this.pipelines = new Map();
    const {instanceBindGroups, skinnedBindGroups} = gpu.frameData;
    this.layout = this.createLayout(instanceBindGroups);
    this.skinnedLayout = this.createLayout(skinnedBindGroups);
  }

  getAlphaMode(material: AssetMaterial): AlphaMode {
    return this.shader.alphaMode ?? material.alphaMode;
  }

  get(pass: Pass, material: AssetMaterial, isMirrored: boolean, isSkinned: boolean): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }
    const alphaMode = this.getAlphaMode(material);
    const variant = getVariant(material, alphaMode, isMirrored, isSkinned);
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
    const {doubleSided} = material;
    const alphaMode = this.getAlphaMode(material);
    const {module, name} = this.shader;
    return this.gpu.device.createRenderPipeline({
      label: `gpusophila ${name} ${alphaMode}`,
      layout: isSkinned ? this.skinnedLayout : this.layout,
      vertex: {
        module,
        entryPoint: isSkinned ? 'gs_internal_skinnedVertexMain' : 'gs_internal_vertexMain',
        buffers: isSkinned ? VERTEX_BUFFERS : VERTEX_BUFFERS.slice(0, UNSKINNED_BUFFER_COUNT),
      },
      fragment: createFragment(module, pass.format, alphaMode),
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
    const {uniformLayout} = this.shader;
    return device.createPipelineLayout({
      label: `gpusophila ${this.shader.name}`,
      bindGroupLayouts: [
        frameData.passBindGroups.layout, instances.layout, resources.textures.layout, ...(uniformLayout ? [uniformLayout] : []),
      ],
    });
  }

  clear(): void {
    this.pipelines.clear();
  }
}

export {ModelPipelines};
export type {ModelShaderModule};
