import type {AssetMaterial} from '../asset/AssetPack.ts';
import {DEPTH_FORMAT} from '../gpu/CanvasTarget.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass} from '../gpu/Pass.ts';
import {STANDARD_WGSL} from './standardWgsl.ts';

const LABEL = 'gpusophila standard';
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;

/** In the order of shaderLocation: position, normal and uv */
const VERTEX_BUFFERS: GPUVertexBufferLayout[] = ([[3, 'float32x3'], [3, 'float32x3'], [2, 'float32x2']] as const)
  .map(([floats, format], shaderLocation) => ({
    arrayStride: floats * FLOAT_BYTES,
    attributes: [{shaderLocation, format, offset: 0}],
  }));

const BLEND: GPUBlendState = {
  color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha'},
  alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'},
};

/** A number, because building a string for each draw allocates memory */
const getVariant = ({alphaMode, doubleSided}: AssetMaterial, isMirrored: boolean): number => {
  const alpha = alphaMode === 'opaque' ? 0 : alphaMode === 'mask' ? 1 : 2;
  return alpha * 4 + (doubleSided ? 2 : 0) + (isMirrored ? 1 : 0);
};

/** Pipelines of StandardRenderer, each of which is created when it is first needed */
class StandardPipelines {
  private readonly gpu: Gpu;
  /** pass format -> variant -> pipeline */
  private readonly pipelines: Map<string, Map<number, GPURenderPipeline>>;
  private module: GPUShaderModule | null;
  private layout: GPUPipelineLayout | null;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.pipelines = new Map();
    this.module = null;
    this.layout = null;
  }

  get(pass: Pass, material: AssetMaterial, isMirrored: boolean): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }
    const variant = getVariant(material, isMirrored);
    let pipeline = pipelines.get(variant);
    if (!pipeline) {
      pipeline = this.create(pass, material, isMirrored);
      pipelines.set(variant, pipeline);
    }
    return pipeline;
  }

  private create(pass: Pass, {alphaMode, doubleSided}: AssetMaterial, isMirrored: boolean): GPURenderPipeline {
    const {device} = this.gpu;
    this.module ??= device.createShaderModule({label: LABEL, code: STANDARD_WGSL});
    this.layout ??= this.createLayout();
    const {module, layout} = this;
    const blends = alphaMode === 'blend';
    return device.createRenderPipeline({
      label: `${LABEL} ${alphaMode}`,
      layout,
      vertex: {module, buffers: VERTEX_BUFFERS},
      fragment: {
        module,
        constants: {
          ...getFragmentConstants(pass.colorMode),
          IS_OPAQUE: alphaMode === 'opaque' ? 1 : 0,
          IS_MASK: alphaMode === 'mask' ? 1 : 0,
        },
        targets: [{format: pass.colorFormat, blend: blends ? BLEND : undefined}],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: doubleSided ? 'none' : 'back',
        // mirroring turns the front of a triangle clockwise
        frontFace: isMirrored ? 'cw' : 'ccw',
      },
      // what is behind a transparent surface must not be hidden by it
      depthStencil: {format: DEPTH_FORMAT, depthWriteEnabled: !blends, depthCompare: 'less'},
      multisample: {count: pass.samples},
    });
  }

  private createLayout(): GPUPipelineLayout {
    const {device, passArena, instanceArena, resources} = this.gpu;
    return device.createPipelineLayout({
      label: LABEL,
      bindGroupLayouts: [passArena.layout, instanceArena.layout, resources.textures.layout],
    });
  }

  clear(): void {
    this.pipelines.clear();
    this.module = null;
    this.layout = null;
  }
}

export {StandardPipelines};
