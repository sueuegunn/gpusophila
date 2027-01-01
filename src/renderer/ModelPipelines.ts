import type {AlphaMode, AssetMaterial} from '../asset/AssetPack.ts';
import type {ArenaBindGroups} from '../gpu/ArenaBindGroups.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {FramebufferTextures} from '../gpu/Framebuffer.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass, PassFormat} from '../gpu/Pass.ts';

/** `add` is only for shaders, because glTF has no such material */
type ShaderAlphaMode = AlphaMode | 'add';

type ModelShaderModule = {
  /** Name in messages */
  readonly name: string;
  readonly module: GPUShaderModule;
  /** Used instead of that of each material */
  readonly alphaMode?: ShaderAlphaMode;
  /** Layout of bind group 3 */
  readonly inputLayout?: GPUBindGroupLayout | null;
  /** Drawn to instead of the screen */
  readonly target?: FramebufferTextures;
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

const BLENDS: Readonly<Record<ShaderAlphaMode, GPUBlendState | undefined>> = {
  opaque: undefined,
  mask: undefined,
  blend: {
    color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha'},
    alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'},
  },
  add: {
    color: {srcFactor: 'src-alpha', dstFactor: 'one'},
    alpha: {srcFactor: 'zero', dstFactor: 'one'},
  },
};

const ALPHA_MODE_NUMBERS: Readonly<Record<ShaderAlphaMode, number>> = {opaque: 0, mask: 1, blend: 2, add: 3};

/** Whether it is drawn after everything else, and casts no shadow */
const isTransparent = (alphaMode: ShaderAlphaMode): boolean => alphaMode === 'blend' || alphaMode === 'add';

/** What decides a pipeline besides the format of the pass and the material */
type DrawKind = {
  readonly isMirrored: boolean;
  readonly isSkinned: boolean;
  readonly hasCopies: boolean;
};

/** Number of the buffers that a mesh without a skin has */
const UNSKINNED_BUFFER_COUNT = 3;

/** A number, because building a string for each draw allocates memory */
const getVariant = (alphaMode: ShaderAlphaMode, doubleSided: boolean, isMirrored: boolean, isSkinned: boolean, hasCopies: boolean): number => {
  return ALPHA_MODE_NUMBERS[alphaMode] * 16 +
    (hasCopies ? 8 : 0) + (isSkinned ? 4 : 0) + (doubleSided ? 2 : 0) + (isMirrored ? 1 : 0);
};

const createFragment = (
  module: GPUShaderModule,
  {kind, color, colorMode}: PassFormat,
  target: FramebufferTextures | undefined,
  alphaMode: ShaderAlphaMode,
  hasCopies: boolean,
): GPUFragmentState | undefined => {
  const constants = {
    gs_internal_IS_OPAQUE: alphaMode === 'opaque' ? 1 : 0,
    gs_internal_IS_MASK: alphaMode === 'mask' ? 1 : 0,
    gs_internal_HAS_COPIES: hasCopies ? 1 : 0,
    gs_internal_IS_REVERSED: kind === 'depth' ? 1 : 0,
  };
  if (target) {
    return {module, entryPoint: 'gs_internal_writeMain', constants, targets: Object.values(target).map((format) => ({format}))};
  }
  if (!color) {
    // only depth is written without a fragment shader, unless it cuts something out
    return alphaMode === 'mask' ? {module, entryPoint: 'gs_internal_shadowFragmentMain', constants, targets: []} : undefined;
  }
  return {
    module,
    entryPoint: 'gs_internal_fragmentMain',
    constants: {...constants, ...getFragmentConstants(colorMode)},
    targets: [{format: color, blend: BLENDS[alphaMode]}],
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

  private getAlphaMode(material: AssetMaterial): ShaderAlphaMode {
    return this.shader.alphaMode ?? material.alphaMode;
  }

  get(pass: Pass, material: AssetMaterial, isMirrored: boolean, isSkinned: boolean, hasCopies = false): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }
    const alphaMode = this.getAlphaMode(material);
    const variant = getVariant(alphaMode, material.doubleSided, isMirrored, isSkinned, hasCopies);
    let pipeline = pipelines.get(variant);
    if (!pipeline) {
      pipeline = this.create(pass, material, {isMirrored, isSkinned, hasCopies});
      pipelines.set(variant, pipeline);
    }
    return pipeline;
  }

  private create(pass: Pass, material: AssetMaterial, {isMirrored, isSkinned, hasCopies}: DrawKind): GPURenderPipeline {
    const {doubleSided} = material;
    const alphaMode = this.getAlphaMode(material);
    const {module, name, target} = this.shader;
    return this.gpu.device.createRenderPipeline({
      label: `gpusophila ${name} ${alphaMode}`,
      layout: isSkinned ? this.skinnedLayout : this.layout,
      vertex: {
        module,
        entryPoint: isSkinned ? 'gs_internal_skinnedVertexMain' : 'gs_internal_vertexMain',
        constants: {gs_internal_HAS_COPIES: hasCopies ? 1 : 0},
        buffers: isSkinned ? VERTEX_BUFFERS : VERTEX_BUFFERS.slice(0, UNSKINNED_BUFFER_COUNT),
      },
      fragment: createFragment(module, pass.format, target, alphaMode, hasCopies),
      primitive: {
        topology: 'triangle-list',
        cullMode: doubleSided ? 'none' : 'back',
        // mirroring turns the front of a triangle clockwise
        frontFace: isMirrored ? 'cw' : 'ccw',
      },
      // what is behind a transparent surface must not be hidden by it
      depthStencil: {format: pass.format.depth, depthWriteEnabled: !isTransparent(alphaMode), depthCompare: pass.format.kind === 'depth' ? 'greater' : 'less'},
      multisample: {count: pass.format.samples},
    });
  }

  private createLayout(instances: ArenaBindGroups): GPUPipelineLayout {
    const {device, frameData, resources} = this.gpu;
    const {inputLayout} = this.shader;
    return device.createPipelineLayout({
      label: `gpusophila ${this.shader.name}`,
      bindGroupLayouts: [
        frameData.passBindGroups.layout, instances.layout, resources.textures.layout, ...(inputLayout ? [inputLayout] : []),
      ],
    });
  }

  clear(): void {
    this.pipelines.clear();
  }
}

export {ModelPipelines, isTransparent};
export type {ModelShaderModule, ShaderAlphaMode};
