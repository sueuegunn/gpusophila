import {CanvasTarget} from '../gpu/CanvasTarget.ts';
import {OUTPUT_WGSL} from '../gpu/commonWgsl.ts';
import {checkTextures, getTexturesKey, type Framebuffer, type FramebufferTextures} from '../gpu/Framebuffer.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {fail} from '../log.ts';
import type {UniformFields} from './fields.ts';
import {checkCode, compile} from './shaderCode.ts';
import {
  ShaderInputs, checkReadOnly, type AnyInputValues, type BufferDeclarations, type None, type ShaderInputValues, type TextureDeclarations,
} from './ShaderInputs.ts';
import {createTexelsWgsl} from './texelsWgsl.ts';

type ReadOnlyBuffers = BufferDeclarations<'read'>;

/** `null` is the screen */
type ScreenShaderTarget = FramebufferTextures | null;

type ScreenShaderOptions<
  Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers, Textures extends TextureDeclarations, Target extends ScreenShaderTarget,
> = {
  /** Values that `frame.runScreen()` receives, which the code reads as `gs_uniforms.name` */
  readonly uniforms?: Uniforms;
  /** Storage buffers that `frame.runScreen()` receives, which the code reads by their names */
  readonly buffers?: Buffers;
  /** Framebuffers that `frame.runScreen()` receives, which the code reads with `gs_read_name(uv)` or `gs_sample_name(uv)` */
  readonly textures?: Textures;
  /** Textures of a framebuffer, to draw to them instead of the screen */
  readonly target?: Target;
  /**
   * WGSL that has `fn shade(pixel: gs_Pixel) -> gs_Output`, \
   * or `fn write(pixel: gs_Pixel) -> gs_Texels` if there is a `target`
   */
  readonly fragment: string;
};

type RunScreenOptions<
  Uniforms extends UniformFields, Buffers extends ReadOnlyBuffers, Textures extends TextureDeclarations, Target extends ScreenShaderTarget,
> = {
  /** All of its pixels are replaced */
  readonly target: Target extends FramebufferTextures ? Framebuffer<Target> : CanvasTarget;
} & ShaderInputValues<Uniforms, Buffers, Textures>;

const OWNER = 'ScreenShader';

const WIDTH = 'gs_internal_width';
const HEIGHT = 'gs_internal_height';

const PIXEL_WGSL = /* wgsl */`
struct gs_Pixel {
  uv: vec2f,
  pixel: vec2u,
  size: vec2f,
}

@vertex
fn gs_internal_screenVertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  // one triangle that covers everything
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn gs_internal_getPixel(position: vec4f) -> gs_Pixel {
  var pixel: gs_Pixel;
  pixel.size = vec2f(gs_uniforms.${WIDTH}, gs_uniforms.${HEIGHT});
  pixel.uv = position.xy / pixel.size;
  pixel.pixel = vec2u(position.xy);
  return pixel;
}
`;

const SHADE_WGSL = /* wgsl */`
${OUTPUT_WGSL}
fn gs_createColor(color: vec3f) -> gs_Output {
  var output: gs_Output;
  output.color = vec4f(color, 1.0);
  return output;
}

@fragment
fn gs_internal_screenMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return vec4f(shade(gs_internal_getPixel(position)).color.rgb, 1.0);
}
`;

const createWriteWgsl = (target: FramebufferTextures): string => /* wgsl */`
${createTexelsWgsl(target)}
@fragment
fn gs_internal_screenMain(@builtin(position) position: vec4f) -> gs_internal_Targets {
  return gs_internal_toTargets(write(gs_internal_getPixel(position)));
}
`;

type ScreenShaderParts<Target extends ScreenShaderTarget> = {
  readonly target: Target;
  readonly module: GPUShaderModule;
  readonly inputs: ShaderInputs;
};

/** Your own code that decides every pixel of a screen or a framebuffer, usually from what was drawn to other framebuffers */
class ScreenShader<
  Uniforms extends UniformFields = None,
  Buffers extends ReadOnlyBuffers = None,
  Textures extends TextureDeclarations = None,
  Target extends ScreenShaderTarget = null,
> {
  /** What `frame.runScreen()` must receive */
  readonly uniforms: Uniforms;
  readonly buffers: Buffers;
  readonly textures: Textures;
  readonly target: Target;
  /** @internal */
  readonly gpu: Gpu;
  private readonly targetKey: string | null;
  private readonly module: GPUShaderModule;
  private readonly inputs: ShaderInputs;
  private readonly layout: GPUPipelineLayout;
  /** By the number of samples. Everything else about a target is fixed. */
  private readonly pipelines: Map<number, GPURenderPipeline>;

  private constructor(gpu: Gpu, declared: {uniforms: Uniforms; buffers: Buffers; textures: Textures}, {target, module, inputs}: ScreenShaderParts<Target>) {
    this.gpu = gpu;
    this.uniforms = declared.uniforms;
    this.buffers = declared.buffers;
    this.textures = declared.textures;
    this.target = target;
    this.targetKey = target && getTexturesKey(target);
    this.module = module;
    this.inputs = inputs;
    this.layout = gpu.device.createPipelineLayout({label: 'gpusophila screen', bindGroupLayouts: [inputs.layout]});
    this.pipelines = new Map();
  }

  /** Throws if the code has a mistake, with its line */
  static async create<
    const Uniforms extends UniformFields = None,
    const Buffers extends ReadOnlyBuffers = None,
    const Textures extends TextureDeclarations = None,
    const Target extends ScreenShaderTarget = null,
  >(
    gpu: Gpu,
    options: ScreenShaderOptions<Uniforms, Buffers, Textures, Target>,
  ): Promise<ScreenShader<Uniforms, Buffers, Textures, Target>> {
    const {uniforms = {} as Uniforms, buffers = {} as Buffers, textures = {} as Textures, fragment} = options;
    const target = (options.target ?? null) as Target;
    checkCode(OWNER, 'fragment', fragment, target ? 'screenWrite' : 'screenShade');
    checkReadOnly(OWNER, buffers);
    if (target) {
      checkTextures('ScreenShader.create(): target', target, gpu.device.limits);
    }
    const inputs = new ShaderInputs(gpu, {
      owner: OWNER, uniforms, buffers, textures, internalUniforms: {[WIDTH]: 'f32', [HEIGHT]: 'f32'},
      group: 0, visibility: GPUShaderStage.FRAGMENT, reservedBuffers: 0,
    });
    inputs.checkSampling(fragment);
    const libraryCode = inputs.wgsl + PIXEL_WGSL + (target ? createWriteWgsl(target) : SHADE_WGSL);
    const module = await compile(gpu, OWNER, {fragment}, libraryCode);
    return new ScreenShader<Uniforms, Buffers, Textures, Target>(gpu, {uniforms, buffers, textures}, {target, module, inputs});
  }

  /** @internal Throws if the code does not write what the target has */
  assertFits(target: CanvasTarget | Framebuffer): void {
    const {targetKey} = this;
    const key = target instanceof CanvasTarget ? null : target.texturesKey;
    if (key === targetKey) {
      return;
    }
    if (targetKey === null) {
      fail('frame.runScreen(): the target is a framebuffer, but the shader draws to the screen. Create the shader with `target`.');
    }
    if (key === null) {
      fail('frame.runScreen(): the target is a canvas, but the shader writes to a framebuffer. Create the shader without `target`.');
    }
    fail(`frame.runScreen(): the framebuffer has {${key}}, but the target of the shader is {${targetKey}}. Use the same object for both.`);
  }

  /** @internal */
  run(encoder: GPUCommandEncoder, target: CanvasTarget | Framebuffer, options: AnyInputValues): void {
    const {inputs, gpu: {frameData}} = this;
    // before the pass begins, because this throws at mistakes
    const bindGroup = inputs.bind(options, 'linear', target instanceof CanvasTarget ? null : target);
    const {data} = frameData.uniforms;
    const {offsets} = inputs.writer!;
    const {width, height} = target.pixels;
    data[inputs.uniformStart + offsets[WIDTH]] = width;
    data[inputs.uniformStart + offsets[HEIGHT]] = height;

    const attachments = target.createColorAttachments('linear');
    const pass = encoder.beginRenderPass({
      label: 'gpusophila screen',
      // every pixel is replaced, and clearing is faster than loading
      colorAttachments: attachments.map((attachment) => ({...attachment, loadOp: 'clear', storeOp: 'store'})),
    });
    pass.setPipeline(this.getPipeline(target));
    pass.setBindGroup(0, bindGroup, inputs.offsets);
    pass.draw(3);
    pass.end();
  }

  private getPipeline(target: CanvasTarget | Framebuffer): GPURenderPipeline {
    const {module, layout, pipelines} = this;
    const {frameSamples} = target;
    let pipeline = pipelines.get(frameSamples);
    if (!pipeline) {
      const targets = target.getFormats('linear').map((format) => ({format}));
      pipeline = this.gpu.device.createRenderPipeline({
        label: 'gpusophila screen',
        layout,
        vertex: {module, entryPoint: 'gs_internal_screenVertexMain'},
        fragment: {module, entryPoint: 'gs_internal_screenMain', targets},
        multisample: {count: frameSamples},
      });
      pipelines.set(frameSamples, pipeline);
    }
    return pipeline;
  }
}

export {ScreenShader};
export type {RunScreenOptions, ScreenShaderOptions, ScreenShaderTarget};
