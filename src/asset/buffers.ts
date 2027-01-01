import type {AssetBuffer, AssetIndices} from './AssetPack.ts';

const toFloatBuffer = (values: ArrayLike<number>): AssetBuffer => {
  return {data: new Uint8Array(Float32Array.from(values).buffer)};
};

/** Uses 16 bits if they are enough for the number of vertices */
const toIndices = (values: ArrayLike<number>, vertexCount: number): AssetIndices => {
  const isSmall = vertexCount <= 0xffff;
  const array = isSmall ? Uint16Array.from(values) : Uint32Array.from(values);
  return {
    buffer: {data: new Uint8Array(array.buffer)},
    format: isSmall ? 'uint16' : 'uint32',
    count: values.length,
  };
};

export {toFloatBuffer, toIndices};
