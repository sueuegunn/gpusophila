import type {Gpu} from '../gpu/Gpu.ts';
import {fail} from '../log.ts';
import type {UniformFields} from './fields.ts';
import {checkCode, compile} from './shaderCode.ts';
import {ShaderInputs, type AnyInputValues, type BufferDeclarations, type None, type ShaderInputValues} from './ShaderInputs.ts';

type ComputeShaderOptions<Uniforms extends UniformFields, Buffers extends BufferDeclarations> = {
  /** Values that `frame.compute()` receives, which the code reads as `gs_uniforms.name` */
  readonly uniforms?: Uniforms;
  /** Storage buffers that `frame.compute()` receives, which the code uses by their names */
  readonly buffers: Buffers;
  /** WGSL that has `fn compute(index: u32)`, which runs once for each index */
  readonly code: string;
};

type ComputeOptions<Uniforms extends UniformFields, Buffers extends BufferDeclarations> = {
  /** How many times the code runs, with the indexes from 0 to count - 1 */
  readonly count: number;
} & ShaderInputValues<Uniforms, Buffers>;

const WORKGROUP_SIZE = 64;

const COUNT = 'gs_internal_count';

const MAIN_WGSL = /* wgsl */`
@compute @workgroup_size(${WORKGROUP_SIZE})
fn gs_internal_computeMain(@builtin(global_invocation_id) id: vec3u) {
  // the last group may be larger than what remains
  if (id.x < u32(gs_uniforms.${COUNT})) {
    compute(id.x);
  }
}
`;

/** Your own code that calculates on the GPU, and writes the results to storage buffers */
class ComputeShader<Uniforms extends UniformFields = None, Buffers extends BufferDeclarations = BufferDeclarations> {
  /** What `frame.compute()` must receive */
  readonly uniforms: Uniforms;
  readonly buffers: Buffers;
  /** @internal */
  readonly gpu: Gpu;
  private readonly pipeline: GPUComputePipeline;
  private readonly inputs: ShaderInputs;

  private constructor(gpu: Gpu, uniforms: Uniforms, buffers: Buffers, pipeline: GPUComputePipeline, inputs: ShaderInputs) {
    this.gpu = gpu;
    this.uniforms = uniforms;
    this.buffers = buffers;
    this.pipeline = pipeline;
    this.inputs = inputs;
  }

  /** Throws if the code has a mistake, with its line */
  static async create<const Uniforms extends UniformFields = None, const Buffers extends BufferDeclarations = BufferDeclarations>(
    gpu: Gpu,
    {uniforms, buffers, code}: ComputeShaderOptions<Uniforms, Buffers>,
  ): Promise<ComputeShader<Uniforms, Buffers>> {
    const owner = 'ComputeShader';
    checkCode(owner, 'compute', code);
    if (!Object.values(buffers ?? {}).some(({access}) => access === 'write')) {
      fail('ComputeShader.create(): no buffer has the access "write", so the results would be lost.');
    }
    const inputs = new ShaderInputs(gpu, {
      owner, uniforms, buffers, internalUniforms: {[COUNT]: 'f32'},
      group: 0, visibility: GPUShaderStage.COMPUTE, reservedBuffers: 0,
    });
    const module = await compile(gpu, owner, {compute: code}, inputs.wgsl + MAIN_WGSL);
    const pipeline = gpu.device.createComputePipeline({
      label: 'gpusophila compute',
      layout: gpu.device.createPipelineLayout({bindGroupLayouts: [inputs.layout]}),
      compute: {module, entryPoint: 'gs_internal_computeMain'},
    });
    return new ComputeShader<Uniforms, Buffers>(gpu, uniforms ?? {} as Uniforms, buffers, pipeline, inputs);
  }

  /** @internal */
  run(encoder: GPUCommandEncoder, options: {readonly count: number} & AnyInputValues): void {
    const {inputs, gpu: {device, frameData}} = this;
    const {count} = options;
    const bindGroup = inputs.bind(options, 'linear');
    inputs.checkCount('frame.compute()', count, device.limits.maxComputeWorkgroupsPerDimension * WORKGROUP_SIZE);
    frameData.uniforms.data[inputs.uniformStart + inputs.writer!.offsets[COUNT]] = count;

    const pass = encoder.beginComputePass({label: 'gpusophila compute'});
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup, inputs.offsets);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_SIZE));
    pass.end();
  }
}

export {ComputeShader};
export type {ComputeOptions, ComputeShaderOptions};
