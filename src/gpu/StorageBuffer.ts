import {fail} from '../log.ts';
import {FieldWriter, type FieldValueTypes} from '../shader/fields.ts';
import type {Gpu} from './Gpu.ts';

type StorageFields = Readonly<Record<string, keyof FieldValueTypes>>;

type StorageItem<Fields extends StorageFields> = {
  readonly [Name in keyof Fields]: FieldValueTypes[Fields[Name]];
};

type StorageBufferOptions<Fields extends StorageFields> = {
  /** What each item has. Shaders that use the buffer must declare the same fields in the same order. */
  readonly fields: Fields;
  /** Number of items, which can not change later */
  readonly count: number;
  /** Returns the first values of an item. Everything is 0 by default. */
  readonly init?: (index: number) => StorageItem<Fields>;
};

/** Identifies a layout, because buffers with the same one can replace each other */
const getLayoutKey = (fields: StorageFields): string => {
  return Object.entries(fields).map(([name, type]) => `${name}: ${type}`).join(', ');
};

/** Items in the memory of the GPU, which shaders can read and compute shaders can also write */
class StorageBuffer<Fields extends StorageFields = StorageFields> {
  readonly fields: Fields;
  readonly count: number;
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly buffer: GPUBuffer;
  /** @internal */
  readonly layoutKey: string;
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, {fields, count, init}: StorageBufferOptions<Fields>) {
    const name = 'createStorageBuffer()';
    const writer = new FieldWriter(fields, {structName: 'Item', declaredBy: name, usedBy: `${name}: the result of init()`});
    const {maxStorageBufferBindingSize, maxBufferSize} = gpu.device.limits;
    const maxCount = Math.floor(Math.min(maxStorageBufferBindingSize, maxBufferSize) / writer.byteSize);
    if (Object.keys(fields).length === 0) {
      fail(`${name}: fields is empty. Declare what each item has.`);
    }
    if (Object.values<string>(fields).includes('color')) {
      fail(`${name}: a field can not be "color", because the numbers of a color depend on the colorMode of each pass. Use vec3f or vec4f, or give colors by uniforms.`);
    }
    if (!(Number.isInteger(count) && count >= 1 && count <= maxCount)) {
      fail(`${name}: count is ${count}, but it must be a whole number from 1 to ${maxCount} for these fields on this GPU.`);
    }
    this.gpu = gpu;
    this.fields = fields;
    this.count = count;
    this.layoutKey = getLayoutKey(fields);
    this.buffer = this.createBuffer(writer, init);
    this._isDisposed = false;
  }

  private createBuffer(writer: FieldWriter, init: StorageBufferOptions<Fields>['init']): GPUBuffer {
    // written before the buffer exists, because init() may throw
    const data = init && new Float32Array(this.count * writer.byteSize / 4);
    for (let i = 0; data && i < this.count; i++) {
      writer.write(data, i * writer.byteSize / 4, init(i), 'linear');
    }
    const buffer = this.gpu.device.createBuffer({
      label: 'gpusophila storage',
      size: this.count * writer.byteSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      mappedAtCreation: data !== undefined,
    });
    if (data) {
      new Float32Array(buffer.getMappedRange()).set(data);
      buffer.unmap();
    }
    return buffer;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.gpu.hasFrame) {
      fail('StorageBuffer.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    this._isDisposed = true;
    this.gpu.forget(this);
    this.buffer.destroy();
  }
}

export {StorageBuffer, getLayoutKey};
export type {StorageBufferOptions, StorageFields, StorageItem};
