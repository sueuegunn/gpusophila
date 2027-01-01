import type {ColorMode} from '../gpu/colorMode.ts';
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
type ShaderInputValues<Uniforms extends UniformFields, Buffers extends BufferDeclarations> =
  ([keyof Uniforms] extends [never] ? {readonly uniforms?: None} : {readonly uniforms: UniformValues<Uniforms>}) &
  ([keyof Buffers] extends [never] ? {readonly buffers?: None} : {readonly buffers: BufferValues<Buffers>});

type AnyInputValues = {
  readonly uniforms?: Readonly<Record<string, unknown>>;
  readonly buffers?: Readonly<Record<string, StorageBuffer | undefined>>;
};

type ShaderInputsOptions = {
  /** Class of the shader, for messages */
  readonly owner: string;
  readonly uniforms?: UniformFields;
  readonly internalUniforms?: Readonly<Record<string, 'f32'>>;
  readonly buffers?: BufferDeclarations;
  /** Number of the bind group */
  readonly group: number;
  readonly visibility: GPUShaderStageFlags;
  /** Storage buffers that the library itself uses in the same stage */
  readonly reservedBuffers: number;
};

type Binding = {readonly name: string; readonly access: 'read' | 'write'; readonly layoutKey: string};

type CachedBindGroup = {
  readonly chunkIndex: number;
  readonly buffers: readonly StorageBuffer[];
  readonly bindGroup: GPUBindGroup;
};

/** Uniforms and storage buffers that a user declares for one shader, in one bind group */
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
  private cache: CachedBindGroup[];

  constructor(gpu: Gpu, options: ShaderInputsOptions) {
    const {owner, uniforms = {}, internalUniforms = {}, buffers = {}, group} = options;
    const declaredBy = `${owner}.create()`;
    this.gpu = gpu;
    this.owner = owner;
    this.writer = Object.keys({...uniforms, ...internalUniforms}).length === 0 ? null : new FieldWriter(uniforms, {
      structName: 'gs_internal_Uniforms', declaredBy, usedBy: `${owner}: uniforms`, internalFields: internalUniforms,
    });
    this.bindings = Object.entries(buffers).map(([name, {fields, access}]) => ({name, access, layoutKey: getLayoutKey(fields)}));
    this.checkBindings(declaredBy, options.reservedBuffers);
    this.offsets = this.writer ? [0] : [];
    this.uniformStart = 0;
    this.current = [];
    this.cache = [];
    this.wgsl = this.createWgsl(buffers, group);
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
    const {writer, bindings} = this;
    if (!writer && bindings.length === 0) {
      return null;
    }
    const entries = bindings.map(({access}, index): GPUBindGroupLayoutEntry => {
      return {binding: index + 1, visibility, buffer: {type: access === 'write' ? 'storage' : 'read-only-storage'}};
    });
    if (writer) {
      entries.push({binding: 0, visibility, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: writer.byteSize}});
    }
    return this.gpu.device.createBindGroupLayout({label: `gpusophila ${this.owner}`, entries});
  }

  /** Writes the uniforms, and returns what to bind with `offsets` */
  bind(values: AnyInputValues | undefined, mode: ColorMode): GPUBindGroup {
    this.collectBuffers(values?.buffers);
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

  private hasCurrentBuffers({buffers}: CachedBindGroup): boolean {
    for (let i = 0; i < buffers.length; i++) {
      if (buffers[i] !== this.current[i]) {
        return false;
      }
    }
    return true;
  }

  private createBindGroup(chunkIndex: number): GPUBindGroup {
    const {layout, writer, current, gpu: {device, frameData}} = this;
    const entries = current.map(({buffer}, index): GPUBindGroupEntry => ({binding: index + 1, resource: {buffer}}));
    if (writer) {
      entries.push({binding: 0, resource: {...frameData.uniforms.getBinding(chunkIndex), size: writer.byteSize}});
    }
    const bindGroup = device.createBindGroup({label: `gpusophila ${this.owner}`, layout: layout!, entries});
    // those of disposed buffers will never be used again
    this.cache = this.cache.filter(({buffers}) => !buffers.some(({isDisposed}) => isDisposed));
    this.cache.push({chunkIndex, buffers: [...current], bindGroup});
    return bindGroup;
  }
}

export {ShaderInputs};
export type {AnyInputValues, BufferDeclarations, BufferValues, None, ShaderInputValues};
