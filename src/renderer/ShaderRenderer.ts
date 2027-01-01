import type {ModelInstance} from '../asset/ModelInstance.ts';
import {checkTextures, type FramebufferTextures} from '../gpu/Framebuffer.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {MAX_COPIES} from '../gpu/InstanceStruct.ts';
import type {Pass} from '../gpu/Pass.ts';
import {fail} from '../log.ts';
import type {UniformFields} from '../shader/fields.ts';
import {checkCode, compile} from '../shader/shaderCode.ts';
import {ShaderInputs, type BufferDeclarations, type None, type ShaderInputValues, type TextureDeclarations} from '../shader/ShaderInputs.ts';
import {ModelDrawer} from './ModelDrawer.ts';
import {isTransparent, type ShaderAlphaMode} from './ModelPipelines.ts';
import {createModelWgsl} from './modelWgsl.ts';

type ReadOnlyBuffers = BufferDeclarations<'read'>;

type ShaderRendererOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None, Textures extends TextureDeclarations = None> = {
  /** Values that `draw()` receives, which the code reads as `gs_uniforms.name` */
  readonly uniforms?: Uniforms;
  /** Storage buffers that `draw()` receives, which the code reads by their names */
  readonly buffers?: Buffers;
  /** Framebuffers that `draw()` receives, which the code reads with `gs_read_name(uv)` */
  readonly textures?: Textures;
  /**
   * Textures of a framebuffer, to draw to them instead of the screen. \
   * The code of `fragment` must have `fn write(surface: gs_Surface) -> gs_Texels`.
   */
  readonly target?: FramebufferTextures;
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

type ShaderDrawOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None, Textures extends TextureDeclarations = None> =
  ShaderInputValues<Uniforms, Buffers, Textures>;

type ShaderCopiesOptions<Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers = None, Textures extends TextureDeclarations = None> = {
  /** How many copies to draw, whose `copyIndex` is from 0 to count - 1 */
  readonly count: number;
} & ShaderInputValues<Uniforms, Buffers, Textures>;

/** The library reads the records of instances and the bones in the same shader */
const RESERVED_BUFFERS = 2;

/** The shadow map, the texture of the material, and the ambient occlusion */
const RESERVED_TEXTURES = 3;

const OWNER = 'ShaderRenderer';

const checkOptions = (gpu: Gpu, options: ShaderRendererOptions<UniformFields, ReadOnlyBuffers, TextureDeclarations>): void => {
  const {buffers = {}, target, alphaMode, vertex, fragment} = options;
  if (vertex !== undefined) {
    checkCode(OWNER, 'vertex', vertex);
  }
  if (fragment !== undefined) {
    checkCode(OWNER, 'fragment', fragment, target ? 'write' : 'fragment');
  }
  if (Object.values<{access: string}>(buffers).some(({access}) => access === 'write')) {
    fail('ShaderRenderer.create(): a renderer can only read buffers. Use the access "read", and write to them with a ComputeShader.');
  }
  if (!target) {
    return;
  }
  checkTextures('ShaderRenderer.create(): target', target, gpu.device.limits);
  if (fragment === undefined) {
    fail('ShaderRenderer.create(): a renderer with a target needs the fragment code, which decides what to write.');
  }
  if (alphaMode && isTransparent(alphaMode)) {
    fail(`ShaderRenderer.create(): alphaMode is "${alphaMode}", but what is written to a framebuffer can not be blended. Use "opaque" or "mask".`);
  }
};

/** Draws models like StandardRenderer, with your own code for their shapes and colors */
class ShaderRenderer<
  Uniforms extends UniformFields = None,
  Buffers extends ReadOnlyBuffers = None,
  Textures extends TextureDeclarations = None,
> {
  private readonly drawer: ModelDrawer;
  private readonly inputs: ShaderInputs;

  private constructor(drawer: ModelDrawer, inputs: ShaderInputs) {
    this.drawer = drawer;
    this.inputs = inputs;
  }

  /** Throws if the code has a mistake, with its line */
  static async create<
    const Uniforms extends UniformFields = None,
    const Buffers extends ReadOnlyBuffers = None,
    const Textures extends TextureDeclarations = None,
  >(
    gpu: Gpu,
    options: ShaderRendererOptions<Uniforms, Buffers, Textures> = {},
  ): Promise<ShaderRenderer<Uniforms, Buffers, Textures>> {
    const {uniforms, buffers, textures, target, alphaMode, vertex, fragment} = options;
    checkOptions(gpu, options);
    const inputs = new ShaderInputs(gpu, {
      owner: OWNER, uniforms, buffers, textures,
      group: 3, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
      reservedBuffers: RESERVED_BUFFERS, reservedTextures: RESERVED_TEXTURES,
    });
    const libraryCode = createModelWgsl({inputs: inputs.wgsl, hasVertex: vertex !== undefined, hasFragment: fragment !== undefined, target});
    const module = await compile(gpu, OWNER, {vertex, fragment}, libraryCode);
    const drawer = new ModelDrawer(gpu, {name: 'shaderRenderer', module, alphaMode, inputLayout: inputs.layout, target});
    return new ShaderRenderer<Uniforms, Buffers, Textures>(drawer, inputs);
  }

  /**
   * Draws the instances with the uniforms, as they are at the time of this call. \
   * The order of drawing is the same as StandardRenderer.
   */
  draw(
    this: [keyof Uniforms | keyof Buffers | keyof Textures] extends [never] ? ShaderRenderer<Uniforms, Buffers, Textures> : never,
    pass: Pass,
    instances: readonly ModelInstance[],
  ): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options: ShaderDrawOptions<Uniforms, Buffers, Textures>): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options?: ShaderDrawOptions<Uniforms, Buffers, Textures>): void {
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
  drawCopies(pass: Pass, instance: ModelInstance, options: ShaderCopiesOptions<Uniforms, Buffers, Textures>): void {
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

  private bindInputs(pass: Pass, encoder: GPURenderPassEncoder, options: ShaderDrawOptions<Uniforms, Buffers, Textures> | undefined): void {
    const {inputs} = this;
    if (inputs.layout) {
      encoder.setBindGroup(3, inputs.bind(options, pass.colorMode, pass.framebuffer), inputs.offsets);
    }
  }

  dispose(): void {
    this.drawer.dispose();
  }
}

export {ShaderRenderer};
export type {ShaderCopiesOptions, ShaderDrawOptions, ShaderRendererOptions};
