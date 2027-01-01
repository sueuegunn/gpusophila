import type {ModelInstance} from '../asset/ModelInstance.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {MAX_COPIES} from '../gpu/InstanceStruct.ts';
import type {Pass} from '../gpu/Pass.ts';
import {fail} from '../log.ts';
import type {UniformFields} from '../shader/fields.ts';
import {checkCode, compile} from '../shader/shaderCode.ts';
import {ShaderInputs, type BufferDeclarations, type None, type ShaderInputValues} from '../shader/ShaderInputs.ts';
import {ModelDrawer} from './ModelDrawer.ts';
import type {ShaderAlphaMode} from './ModelPipelines.ts';
import {createModelWgsl} from './modelWgsl.ts';

type ReadOnlyBuffers = BufferDeclarations<'read'>;

type ShaderRendererOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None> = {
  /** Values that `draw()` receives, which the code reads as `gs_uniforms.name` */
  readonly uniforms?: Uniforms;
  /** Storage buffers that `draw()` receives, which the code reads by their names */
  readonly buffers?: Buffers;
  /**
   * How alpha is used. The material of each model decides by default. \
   * `add` adds the light to what is behind, so the order of drawing does not change the picture.
   */
  readonly alphaMode?: ShaderAlphaMode;
  /** WGSL that has `fn moveVertex(vertex: gs_Vertex) -> gs_Vertex`. Shadows follow it too. */
  readonly vertex?: string;
  /** WGSL that has `fn shade(surface: gs_Surface) -> gs_Output` */
  readonly fragment?: string;
};

type ShaderDrawOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None> = ShaderInputValues<Uniforms, Buffers>;

type ShaderCopiesOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None> = {
  /** How many copies to draw, whose `copyIndex` is from 0 to count - 1 */
  readonly count: number;
} & ShaderInputValues<Uniforms, Buffers>;

/** The library reads the records of instances and the bones in the same shader */
const RESERVED_BUFFERS = 2;

/** Draws models like StandardRenderer, with your own code for their shapes and colors */
class ShaderRenderer<Uniforms extends UniformFields = None, Buffers extends ReadOnlyBuffers = None> {
  private readonly drawer: ModelDrawer;
  private readonly inputs: ShaderInputs;

  private constructor(drawer: ModelDrawer, inputs: ShaderInputs) {
    this.drawer = drawer;
    this.inputs = inputs;
  }

  /** Throws if the code has a mistake, with its line */
  static async create<const Uniforms extends UniformFields = None, const Buffers extends ReadOnlyBuffers = None>(
    gpu: Gpu,
    {uniforms, buffers, alphaMode, vertex, fragment}: ShaderRendererOptions<Uniforms, Buffers> = {},
  ): Promise<ShaderRenderer<Uniforms, Buffers>> {
    const owner = 'ShaderRenderer';
    if (vertex !== undefined) {
      checkCode(owner, 'vertex', vertex);
    }
    if (fragment !== undefined) {
      checkCode(owner, 'fragment', fragment);
    }
    if (Object.values<{access: string}>(buffers ?? {}).some(({access}) => access === 'write')) {
      fail('ShaderRenderer.create(): a renderer can only read buffers. Use the access "read", and write to them with a ComputeShader.');
    }
    const inputs = new ShaderInputs(gpu, {
      owner, uniforms, buffers,
      group: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, reservedBuffers: RESERVED_BUFFERS,
    });
    const libraryCode = createModelWgsl({inputs: inputs.wgsl, hasVertex: vertex !== undefined, hasFragment: fragment !== undefined});
    const module = await compile(gpu, owner, {vertex, fragment}, libraryCode);
    const drawer = new ModelDrawer(gpu, {name: 'shaderRenderer', module, alphaMode, inputLayout: inputs.layout});
    return new ShaderRenderer<Uniforms, Buffers>(drawer, inputs);
  }

  /**
   * Draws the instances with the uniforms, as they are at the time of this call. \
   * The order of drawing is the same as StandardRenderer.
   */
  draw(
    this: [keyof Uniforms | keyof Buffers] extends [never] ? ShaderRenderer<Uniforms, Buffers> : never,
    pass: Pass,
    instances: readonly ModelInstance[],
  ): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options: ShaderDrawOptions<Uniforms, Buffers>): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options?: ShaderDrawOptions<Uniforms, Buffers>): void {
    const encoder = this.drawer.begin(pass, instances);
    if (encoder) {
      this.bindInputs(pass, encoder, options);
      this.drawer.draw(pass, encoder, instances);
    }
  }

  /**
   * Draws one instance many times by one draw call for each primitive. \
   * All copies are at the same place until `moveVertex()` moves each of them by its `copyIndex`.
   */
  drawCopies(pass: Pass, instance: ModelInstance, options: ShaderCopiesOptions<Uniforms, Buffers>): void {
    const encoder = this.drawer.beginCopies(pass, instance);
    if (!encoder) {
      return;
    }
    const {count} = options;
    this.bindInputs(pass, encoder, options);
    this.inputs.checkCount('shaderRenderer.drawCopies()', count, MAX_COPIES);
    if (count > 0) {
      this.drawer.drawCopies(pass, encoder, instance, count);
    }
  }

  private bindInputs(pass: Pass, encoder: GPURenderPassEncoder, options: ShaderDrawOptions<Uniforms, Buffers> | undefined): void {
    const {inputs} = this;
    if (inputs.layout) {
      encoder.setBindGroup(3, inputs.bind(options, pass.colorMode), inputs.offsets);
    }
  }

  dispose(): void {
    this.drawer.dispose();
  }
}

export {ShaderRenderer};
export type {ShaderCopiesOptions, ShaderDrawOptions, ShaderRendererOptions};
