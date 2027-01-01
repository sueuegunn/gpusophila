import type {AlphaMode} from '../asset/AssetPack.ts';
import type {ModelInstance} from '../asset/ModelInstance.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass} from '../gpu/Pass.ts';
import {UniformBindGroups} from '../gpu/UniformBindGroups.ts';
import {ModelDrawer} from './ModelDrawer.ts';
import {createModelWgsl} from './modelWgsl.ts';
import {checkCode, compile} from './shaderCode.ts';
import {UniformWriter, type UniformFields, type UniformValues} from './uniforms.ts';

type NoUniforms = Readonly<Record<never, never>>;

type ShaderRendererOptions<Uniforms extends UniformFields> = {
  /** Values that `draw()` receives, which the code reads as `gs_uniforms.name` */
  readonly uniforms?: Uniforms;
  /** How alpha is used. The material of each model decides by default. */
  readonly alphaMode?: AlphaMode;
  /** WGSL that has `fn moveVertex(vertex: gs_Vertex) -> gs_Vertex`. Shadows follow it too. */
  readonly vertex?: string;
  /** WGSL that has `fn shade(surface: gs_Surface) -> gs_Output` */
  readonly fragment?: string;
};

type ShaderDrawOptions<Uniforms extends UniformFields> = {
  readonly uniforms: UniformValues<Uniforms>;
};

type Parts = {
  readonly drawer: ModelDrawer;
  readonly writer: UniformWriter | null;
  readonly bindGroups: UniformBindGroups | null;
};

/** Draws models like StandardRenderer, with your own code for their shapes and colors */
class ShaderRenderer<Uniforms extends UniformFields = NoUniforms> {
  private readonly gpu: Gpu;
  private readonly parts: Parts;

  private constructor(gpu: Gpu, parts: Parts) {
    this.gpu = gpu;
    this.parts = parts;
  }

  /** Throws if the code has a mistake, with its line */
  static async create<const Uniforms extends UniformFields = NoUniforms>(
    gpu: Gpu,
    {uniforms, alphaMode, vertex, fragment}: ShaderRendererOptions<Uniforms> = {},
  ): Promise<ShaderRenderer<Uniforms>> {
    if (vertex !== undefined) {
      checkCode('vertex', vertex);
    }
    if (fragment !== undefined) {
      checkCode('fragment', fragment);
    }
    const hasUniforms = uniforms && Object.keys(uniforms).length > 0;
    const writer = hasUniforms ? new UniformWriter(uniforms) : null;
    const bindGroups = writer && new UniformBindGroups(gpu.device, gpu.frameData.uniforms, writer.byteSize);
    const module = await compile(gpu, createModelWgsl({uniforms: writer?.wgsl, vertex, fragment}), {vertex, fragment});
    const drawer = new ModelDrawer(gpu, {name: 'shaderRenderer', module, alphaMode, uniformLayout: bindGroups?.layout});
    return new ShaderRenderer<Uniforms>(gpu, {drawer, writer, bindGroups});
  }

  /**
   * Draws the instances with the uniforms, as they are at the time of this call. \
   * The order of drawing is the same as StandardRenderer.
   */
  draw(
    this: [keyof Uniforms] extends [never] ? ShaderRenderer<Uniforms> : never,
    pass: Pass,
    instances: readonly ModelInstance[],
  ): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options: ShaderDrawOptions<Uniforms>): void;
  draw(pass: Pass, instances: readonly ModelInstance[], options?: ShaderDrawOptions<Uniforms>): void {
    const {drawer, writer, bindGroups} = this.parts;
    const encoder = drawer.begin(pass, instances);
    if (!encoder) {
      return;
    }
    if (writer && bindGroups) {
      const {uniforms: arena} = this.gpu.frameData;
      const byteOffset = bindGroups.allocate();
      writer.write(arena.data, byteOffset / 4, options?.uniforms, pass.colorMode);
      encoder.setBindGroup(3, bindGroups.get(arena.chunkIndex), bindGroups.offsets);
    }
    drawer.draw(pass, encoder, instances);
  }

  dispose(): void {
    this.parts.drawer.dispose();
  }
}

export {ShaderRenderer};
export type {ShaderDrawOptions, ShaderRendererOptions};
