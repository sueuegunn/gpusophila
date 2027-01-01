import type {ColorMode} from '../gpu/colorMode.ts';
import {FORMATS, checkTextures, getTexturesKey, type Framebuffer, type FramebufferTextures} from '../gpu/Framebuffer.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {getLayoutKey, type StorageBuffer, type StorageFields} from '../gpu/StorageBuffer.ts';
import {UNIFORM_BYTE_STRIDE, alignUp, defineStruct} from '../gpu/struct.ts';
import {fail} from '../log.ts';
import {FieldWriter, checkName, type UniformFields, type UniformValues} from './fields.ts';

type None = Readonly<Record<never, never>>;

type BufferDeclaration<Access extends string = 'read' | 'write'> = {
  /** The same as those of the buffer */
  readonly fields: StorageFields;
  readonly access: Access;
};

/** Storage buffers by their names in the shader */
type BufferDeclarations<Access extends string = 'read' | 'write'> = Readonly<Record<string, BufferDeclaration<Access>>>;

type BufferValues<Buffers extends BufferDeclarations> = {
  readonly [Name in keyof Buffers]: StorageBuffer<Buffers[Name]['fields']>;
};

/** What to give to a shader each time it runs. What was not declared can be left out. */
type ShaderInputValues<Uniforms extends UniformFields, Buffers extends BufferDeclarations, Textures extends TextureDeclarations = None> =
  ([keyof Uniforms] extends [never] ? {readonly uniforms?: None} : {readonly uniforms: UniformValues<Uniforms>}) &
  ([keyof Buffers] extends [never] ? {readonly buffers?: None} : {readonly buffers: BufferValues<Buffers>}) &
  ([keyof Textures] extends [never] ? {readonly textures?: None} : {readonly textures: TextureValues<Textures>});

/** Framebuffers by their names in the shader */
type TextureDeclarations = Readonly<Record<string, FramebufferTextures>>;

type TextureValues<Textures extends TextureDeclarations> = {
  readonly [Name in keyof Textures]: Framebuffer<Textures[Name]>;
};

type AnyInputValues = {
  readonly uniforms?: Readonly<Record<string, unknown>>;
  readonly buffers?: Readonly<Record<string, StorageBuffer | undefined>>;
  readonly textures?: Readonly<Record<string, Framebuffer | undefined>>;
};

type ShaderInputsOptions = {
  /** Class of the shader, for messages */
  readonly owner: string;
  readonly uniforms?: UniformFields;
  readonly internalUniforms?: Readonly<Record<string, 'f32'>>;
  readonly buffers?: BufferDeclarations;
  readonly textures?: TextureDeclarations;
  /** Number of the bind group */
  readonly group: number;
  readonly visibility: GPUShaderStageFlags;
  /** Storage buffers that the library itself uses in the same stage */
  readonly reservedBuffers: number;
  /** The same for textures */
  readonly reservedTextures?: number;
};

type Binding = {readonly name: string; readonly access: 'read' | 'write'; readonly layoutKey: string};

type TextureBinding = {readonly name: string; readonly texturesKey: string; readonly textures: FramebufferTextures};

type CachedBindGroup = {
  readonly chunkIndex: number;
  readonly buffers: readonly StorageBuffer[];
  readonly framebuffers: readonly Framebuffer[];
  /** Of each framebuffer, which change with its size */
  readonly views: readonly (readonly GPUTextureView[])[];
  readonly bindGroup: GPUBindGroup;
};

/** Throws at a buffer that the code of a renderer would write to */
const checkReadOnly = (owner: string, buffers: BufferDeclarations): void => {
  if (Object.values(buffers).some(({access}) => access === 'write')) {
    fail(`${owner}.create(): a renderer can only read buffers. Use the access "read", and write to them with a ComputeShader.`);
  }
};

const canFilter = (textures: FramebufferTextures): boolean => Object.values(textures).every((format) => FORMATS[format].filterable);

/** Uniforms, storage buffers and framebuffers that a user declares for one shader, in one bind group */
class ShaderInputs {
  /** Declares everything in WGSL */
  readonly wgsl: string;
  /** `null` if the shader has no inputs */
  readonly layout: GPUBindGroupLayout | null;
  /** Dynamic offset of the last `bind()`, reused to allocate no memory in the render loop */
  readonly offsets: number[];
  /** Index in the data of the uniforms where the last `bind()` wrote */
  uniformStart: number;
  readonly writer: FieldWriter | null;

  private readonly gpu: Gpu;
  private readonly owner: string;
  private readonly bindings: readonly Binding[];
  /** What the last `bind()` received, in the order of the bindings */
  private readonly current: StorageBuffer[];
  private readonly textureBindings: readonly TextureBinding[];
  private readonly currentFramebuffers: Framebuffer[];
  /** Exists if the shader may blend neighbors of a framebuffer */
  private readonly sampler: GPUSampler | null;
  private cache: CachedBindGroup[];

  constructor(gpu: Gpu, options: ShaderInputsOptions) {
    const {owner, uniforms = {}, internalUniforms = {}, buffers = {}, textures = {}, group} = options;
    const declaredBy = `${owner}.create()`;
    this.gpu = gpu;
    this.owner = owner;
    this.writer = Object.keys({...uniforms, ...internalUniforms}).length === 0 ? null : new FieldWriter(uniforms, {
      structName: 'gs_internal_Uniforms', declaredBy, usedBy: `${owner}: uniforms`, internalFields: internalUniforms,
    });
    this.bindings = Object.entries(buffers).map(([name, {fields, access}]) => ({name, access, layoutKey: getLayoutKey(fields)}));
    this.textureBindings = Object.entries(textures).map(([name, contents]) => ({name, textures: contents, texturesKey: getTexturesKey(contents)}));
    this.checkBindings(declaredBy, options.reservedBuffers);
    this.checkTextureBindings(declaredBy, options.reservedTextures ?? 0);
    this.offsets = this.writer ? [0] : [];
    this.uniformStart = 0;
    this.current = [];
    this.currentFramebuffers = [];
    this.cache = [];
    this.sampler = this.textureBindings.some((binding) => canFilter(binding.textures))
      ? gpu.device.createSampler({label: `gpusophila ${owner}`, magFilter: 'linear', minFilter: 'linear'})
      : null;
    this.wgsl = this.createWgsl(buffers, group) + this.createTextureWgsl(group);
    this.layout = this.createLayout(options.visibility);
  }

  private checkBindings(declaredBy: string, reservedBuffers: number): void {
    const max = this.gpu.device.limits.maxStorageBuffersPerShaderStage - reservedBuffers;
    if (this.bindings.length > max) {
      fail(`${declaredBy}: there are ${this.bindings.length} buffers, but this GPU allows ${max}. Put fields of several buffers in one.`);
    }
    for (const {name, access, layoutKey} of this.bindings) {
      checkName(declaredBy, name);
      if (layoutKey === '') {
        fail(`${declaredBy}: buffers.${name}.fields is empty. Give the same fields as those of the buffer.`);
      }
      if (access !== 'read' && access !== 'write') {
        fail(`${declaredBy}: buffers.${name}.access is "${access}", but it must be "read" or "write".`);
      }
    }
  }

  private checkTextureBindings(declaredBy: string, reservedTextures: number): void {
    const {limits} = this.gpu.device;
    const max = limits.maxSampledTexturesPerShaderStage - reservedTextures;
    let count = 0;
    for (const {name, textures} of this.textureBindings) {
      checkName(declaredBy, name);
      checkTextures(`${declaredBy}: textures.${name}`, textures, limits);
      count += Object.keys(textures).length;
    }
    if (count > max) {
      fail(`${declaredBy}: there are ${count} textures, but this GPU allows ${max}.`);
    }
  }

  /** Throws if the code blends neighbors of what can not be blended, whose function does not exist */
  checkSampling(code: string): void {
    for (const {name, textures} of this.textureBindings) {
      if (!canFilter(textures) && new RegExp(`\\bgs_sample_${name}\\b`).test(code)) {
        fail(`${this.owner}.create(): gs_sample_${name}() does not exist, because textures.${name} has 32-bit floats, which the GPU can not blend. Use gs_read_${name}(), or put the others in another framebuffer.`);
      }
    }
  }

  /** Declares functions for each framebuffer, which read all of its textures at a place */
  private createTextureWgsl(group: number): string {
    let binding = this.bindings.length + 1;
    const wgsl = this.textureBindings.map(({name, textures}) => {
      const entries = Object.entries(textures).map(([member, format]) => ({member, ...FORMATS[format], texture: `gs_internal_texture${binding}`, binding: binding++}));
      const declarations = entries.map(({texture, binding: number}) => `@group(${group}) @binding(${number}) var ${texture}: texture_2d<f32>;`);
      const reads = entries.map(({member, texture, swizzle}) => `  texels.${member} = textureLoad(${texture}, place, 0).${swizzle};`);
      return `
struct gs_Texels_${name} {
${entries.map(({member, type}) => `  ${member}: ${type},`).join('\n')}
}
${declarations.join('\n')}
fn gs_read_${name}(uv: vec2f) -> gs_Texels_${name} {
  let size = vec2f(textureDimensions(${entries[0].texture}));
  let place = vec2u(clamp(uv * size, vec2f(0.0), size - 1.0));
  var texels: gs_Texels_${name};
${reads.join('\n')}
  return texels;
}
${canFilter(textures) ? `fn gs_sample_${name}(uv: vec2f) -> gs_Texels_${name} {
  var texels: gs_Texels_${name};
${entries.map(({member, texture, swizzle}) => `  texels.${member} = textureSampleLevel(${texture}, gs_internal_sampler, uv, 0.0).${swizzle};`).join('\n')}
  return texels;
}` : ''}
`;
    }).join('');
    return wgsl + (this.sampler ? `@group(${group}) @binding(${binding}) var gs_internal_sampler: sampler;\n` : '');
  }

  private createWgsl(buffers: BufferDeclarations, group: number): string {
    const uniforms = this.writer
      ? `${this.writer.wgsl}@group(${group}) @binding(0) var<uniform> gs_uniforms: gs_internal_Uniforms;\n`
      : '';
    return uniforms + this.bindings.map(({name, access}, index) => {
      const {wgsl} = defineStruct(`gs_Item_${name}`, buffers[name].fields);
      const mode = access === 'write' ? 'read_write' : 'read';
      return `${wgsl}@group(${group}) @binding(${index + 1}) var<storage, ${mode}> ${name}: array<gs_Item_${name}>;\n`;
    }).join('');
  }

  private createLayout(visibility: GPUShaderStageFlags): GPUBindGroupLayout | null {
    const {writer, bindings, textureBindings} = this;
    if (!writer && bindings.length + textureBindings.length === 0) {
      return null;
    }
    const entries = bindings.map(({access}, index): GPUBindGroupLayoutEntry => {
      return {binding: index + 1, visibility, buffer: {type: access === 'write' ? 'storage' : 'read-only-storage'}};
    });
    for (const {textures} of textureBindings) {
      for (const format of Object.values(textures)) {
        const sampleType = FORMATS[format].filterable ? 'float' : 'unfilterable-float';
        entries.push({binding: entries.length + 1, visibility, texture: {sampleType}});
      }
    }
    if (this.sampler) {
      entries.push({binding: entries.length + 1, visibility, sampler: {type: 'filtering'}});
    }
    if (writer) {
      entries.push({binding: 0, visibility, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: writer.byteSize}});
    }
    return this.gpu.device.createBindGroupLayout({label: `gpusophila ${this.owner}`, entries});
  }

  /** Writes the uniforms, and returns what to bind with `offsets`. `drawn` is what the pass draws to. */
  bind(values: AnyInputValues | undefined, mode: ColorMode, drawn: Framebuffer | null = null): GPUBindGroup {
    this.collectBuffers(values?.buffers);
    this.collectFramebuffers(values?.textures, drawn);
    const {uniforms: arena} = this.gpu.frameData;
    let chunkIndex = 0;
    if (this.writer) {
      const byteOffset = arena.allocate(alignUp(this.writer.byteSize, UNIFORM_BYTE_STRIDE) / UNIFORM_BYTE_STRIDE) * UNIFORM_BYTE_STRIDE;
      this.offsets[0] = byteOffset;
      this.uniformStart = byteOffset / 4;
      this.writer.write(arena.data, this.uniformStart, values?.uniforms, mode);
      chunkIndex = arena.chunkIndex;
    }
    return this.findBindGroup(chunkIndex) ?? this.createBindGroup(chunkIndex);
  }

  /** Throws if more items are asked for than any buffer has, because reading outside a buffer gives wrong items silently */
  checkCount(name: string, count: number, max: number): void {
    if (!(Number.isInteger(count) && count >= 0 && count <= max)) {
      fail(`${name}: count is ${count}, but it must be a whole number from 0 to ${max}.`);
    }
    let largest = 0;
    for (const buffer of this.current) {
      largest = Math.max(largest, buffer.count);
    }
    if (this.current.length > 0 && count > largest) {
      fail(`${name}: count is ${count}, but the largest of the buffers has only ${largest} items.`);
    }
  }

  private collectBuffers(buffers: AnyInputValues['buffers']): void {
    for (let i = 0; i < this.bindings.length; i++) {
      const {name, layoutKey} = this.bindings[i];
      const buffer = buffers?.[name];
      if (!buffer) {
        fail(`${this.owner}: buffers.${name} is missing. Give a buffer from gpu.createStorageBuffer().`);
      }
      if (buffer.gpu !== this.gpu) {
        fail(`${this.owner}: buffers.${name} was created by another Gpu. Create it with the same Gpu.`);
      }
      if (buffer.isDisposed) {
        fail(`${this.owner}: buffers.${name} has already been disposed.`);
      }
      if (buffer.layoutKey !== layoutKey) {
        fail(`${this.owner}: buffers.${name} has the fields {${buffer.layoutKey}}, but the shader declares {${layoutKey}}. Use the same object for both.`);
      }
      this.current[i] = buffer;
    }
    this.checkConflict();
  }

  private collectFramebuffers(framebuffers: AnyInputValues['textures'], drawn: Framebuffer | null): void {
    for (let i = 0; i < this.textureBindings.length; i++) {
      const {name, texturesKey} = this.textureBindings[i];
      const framebuffer = framebuffers?.[name];
      if (!framebuffer) {
        fail(`${this.owner}: textures.${name} is missing. Give a framebuffer from gpu.createFramebuffer().`);
      }
      if (framebuffer.gpu !== this.gpu) {
        fail(`${this.owner}: textures.${name} was created by another Gpu. Create it with the same Gpu.`);
      }
      if (framebuffer.isDisposed) {
        fail(`${this.owner}: textures.${name} has already been disposed.`);
      }
      if (framebuffer.texturesKey !== texturesKey) {
        fail(`${this.owner}: textures.${name} has {${framebuffer.texturesKey}}, but the shader declares {${texturesKey}}. Use the same object for both.`);
      }
      if (framebuffer === drawn) {
        fail(`${this.owner}: textures.${name} is what this draws to, and it can not be read at the same time. Use another framebuffer.`);
      }
      if (!framebuffer.hasPicture) {
        fail(`${this.owner}: nothing was drawn to textures.${name}. Draw to it before this, such as with frame.beginFramebufferPass().`);
      }
      this.currentFramebuffers[i] = framebuffer;
    }
  }

  /** WebGPU refuses to write to a buffer that the same shader also sees by another name */
  private checkConflict(): void {
    for (let i = 0; i < this.current.length; i++) {
      const other = this.current.indexOf(this.current[i], i + 1);
      if (other >= 0 && (this.bindings[i].access === 'write' || this.bindings[other].access === 'write')) {
        fail(`${this.owner}: buffers.${this.bindings[i].name} and buffers.${this.bindings[other].name} are the same buffer, and one of them is written. Use two buffers.`);
      }
    }
  }

  private findBindGroup(chunkIndex: number): GPUBindGroup | null {
    for (const cached of this.cache) {
      if (cached.chunkIndex === chunkIndex && this.hasCurrentBuffers(cached)) {
        return cached.bindGroup;
      }
    }
    return null;
  }

  private hasCurrentBuffers({buffers, views}: CachedBindGroup): boolean {
    for (let i = 0; i < buffers.length; i++) {
      if (buffers[i] !== this.current[i]) {
        return false;
      }
    }
    for (let i = 0; i < views.length; i++) {
      if (views[i] !== this.currentFramebuffers[i].views) {
        return false;
      }
    }
    return true;
  }

  private createBindGroup(chunkIndex: number): GPUBindGroup {
    const {layout, writer, sampler, current, currentFramebuffers, gpu: {device, frameData}} = this;
    const entries = current.map(({buffer}, index): GPUBindGroupEntry => ({binding: index + 1, resource: {buffer}}));
    const views = currentFramebuffers.map((framebuffer) => framebuffer.views);
    for (const view of views.flat()) {
      entries.push({binding: entries.length + 1, resource: view});
    }
    if (sampler) {
      entries.push({binding: entries.length + 1, resource: sampler});
    }
    if (writer) {
      entries.push({binding: 0, resource: {...frameData.uniforms.getBinding(chunkIndex), size: writer.byteSize}});
    }
    const bindGroup = device.createBindGroup({label: `gpusophila ${this.owner}`, layout: layout!, entries});
    // those of disposed buffers, or of framebuffers before their size changed, will never be used again
    this.cache = this.cache.filter((cached) => {
      return !cached.buffers.some(({isDisposed}) => isDisposed) && cached.framebuffers.every((framebuffer, i) => framebuffer.views === cached.views[i]);
    });
    this.cache.push({chunkIndex, buffers: [...current], framebuffers: [...currentFramebuffers], views, bindGroup});
    return bindGroup;
  }
}

export {ShaderInputs, checkReadOnly};
export type {AnyInputValues, BufferDeclarations, BufferValues, None, ShaderInputValues, TextureDeclarations, TextureValues};
