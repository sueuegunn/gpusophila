import {at, type Gltf, type GltfAccessor, type GltfIndex} from './types.ts';

type ComponentType = {
  readonly byteSize: number;
  readonly read: (view: DataView, byteOffset: number) => number;
  /** Divisor of normalized integers */
  readonly max: number;
};

const COMPONENT_TYPES: Readonly<Record<number, ComponentType>> = {
  5120: {byteSize: 1, max: 127, read: (view, offset) => view.getInt8(offset)},
  5121: {byteSize: 1, max: 255, read: (view, offset) => view.getUint8(offset)},
  5122: {byteSize: 2, max: 32767, read: (view, offset) => view.getInt16(offset, true)},
  5123: {byteSize: 2, max: 65535, read: (view, offset) => view.getUint16(offset, true)},
  5125: {byteSize: 4, max: 4294967295, read: (view, offset) => view.getUint32(offset, true)},
  5126: {byteSize: 4, max: 1, read: (view, offset) => view.getFloat32(offset, true)},
};

const COMPONENT_COUNTS: Readonly<Record<string, number>> = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16};

type Layout = {
  readonly bufferView: GltfIndex;
  readonly byteOffset: number;
  readonly type: ComponentType;
  readonly count: number;
  readonly components: number;
};

const getComponentType = (componentType: number): ComponentType => {
  const type = COMPONENT_TYPES[componentType];
  if (!type) {
    throw new Error(`componentType ${componentType} is unknown`);
  }
  return type;
};

/** Reads accessors of any layout as plain numbers, so that the GPU receives only one layout */
class AccessorReader {
  private readonly gltf: Gltf;
  private readonly buffers: readonly Uint8Array[];

  constructor(gltf: Gltf, buffers: readonly Uint8Array[]) {
    this.gltf = gltf;
    this.buffers = buffers;
  }

  /** Every component of every element, one after another */
  read(index: GltfIndex, expectedType: string): Float64Array {
    const accessor = at(this.gltf.accessors, index, 'accessors');
    if (accessor.type !== expectedType) {
      throw new Error(`accessors[${index}] is ${accessor.type}, but ${expectedType} is expected`);
    }
    const {bufferView, byteOffset = 0, count} = accessor;
    const type = getComponentType(accessor.componentType);
    const components = COMPONENT_COUNTS[expectedType];
    // without a bufferView, the values are 0
    const values = bufferView === undefined
      ? new Float64Array(count * components)
      : this.readLayout({bufferView, byteOffset, type, count, components});
    this.applySparse(accessor, type, components, values);
    if (!values.every(Number.isFinite)) {
      throw new Error(`accessors[${index}] has a value that is not a number`);
    }
    return accessor.normalized ? values.map((value) => Math.max(value / type.max, -1)) : values;
  }

  private applySparse({sparse}: GltfAccessor, type: ComponentType, components: number, values: Float64Array): void {
    if (!sparse) {
      return;
    }
    const {count, indices} = sparse;
    const targets = this.readLayout({
      bufferView: indices.bufferView,
      byteOffset: indices.byteOffset ?? 0,
      type: getComponentType(indices.componentType),
      count,
      components: 1,
    });
    const replacements = this.readLayout({
      bufferView: sparse.values.bufferView,
      byteOffset: sparse.values.byteOffset ?? 0,
      type,
      count,
      components,
    });
    targets.forEach((target, i) => {
      values.set(replacements.subarray(i * components, (i + 1) * components), target * components);
    });
  }

  private readLayout({bufferView: index, byteOffset, type, count, components}: Layout): Float64Array {
    const bufferView = at(this.gltf.bufferViews, index, 'bufferViews');
    const buffer = at(this.buffers, bufferView.buffer, 'buffers');
    const start = (bufferView.byteOffset ?? 0) + byteOffset;
    const stride = bufferView.byteStride ?? type.byteSize * components;
    const end = start + stride * (count - 1) + type.byteSize * components;
    if (count > 0 && end > buffer.byteLength) {
      throw new Error(`bufferViews[${index}] is read beyond the end of its buffer`);
    }

    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const values = new Float64Array(count * components);
    for (let element = 0; element < count; element++) {
      for (let component = 0; component < components; component++) {
        values[element * components + component] = type.read(view, start + element * stride + component * type.byteSize);
      }
    }
    return values;
  }
}

export {AccessorReader};
