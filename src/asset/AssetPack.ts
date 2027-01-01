import type {Color} from '../Color.ts';
import {ModelInstance} from './ModelInstance.ts';
import type {Transform} from './Transform.ts';

/** Bytes shared by every instance. Knows nothing about the GPU. */
type AssetBuffer = {
  readonly data: Uint8Array<ArrayBuffer>;
};

type AssetAttribute = {
  readonly buffer: AssetBuffer;
  readonly format: GPUVertexFormat;
  readonly byteOffset: number;
  readonly byteStride: number;
};

type AssetIndices = {
  readonly buffer: AssetBuffer;
  readonly format: GPUIndexFormat;
  readonly byteOffset: number;
  readonly count: number;
};

type AssetMaterial = {
  readonly baseColor: Color;
};

type AssetPrimitive = {
  readonly position: AssetAttribute;
  readonly normal: AssetAttribute;
  readonly indices: AssetIndices;
  readonly material: AssetMaterial;
};

type AssetMesh = {
  readonly primitives: readonly AssetPrimitive[];
};

type AssetNode = {
  readonly transform: Transform;
  readonly mesh?: AssetMesh;
  readonly children: readonly AssetNode[];
};

/** Static data of a model, shared by its instances */
class AssetPack {
  readonly roots: readonly AssetNode[];
  /** @internal */
  readonly buffers: readonly AssetBuffer[];

  /** @internal */
  constructor(roots: readonly AssetNode[], buffers: readonly AssetBuffer[]) {
    this.roots = roots;
    this.buffers = buffers;
  }

  instantiate(): ModelInstance {
    return new ModelInstance(this);
  }
}

export {AssetPack};
export type {
  AssetAttribute,
  AssetBuffer,
  AssetIndices,
  AssetMaterial,
  AssetMesh,
  AssetNode,
  AssetPrimitive,
};
