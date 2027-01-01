import type {Color} from '../Color.ts';
import {ModelInstance} from './ModelInstance.ts';
import type {Transform} from './Transform.ts';

/** Bytes shared by every instance. Knows nothing about the GPU. */
type AssetBuffer = {
  readonly data: Uint8Array<ArrayBuffer>;
};

type AssetImage = {
  readonly source: ImageBitmap;
};

type AssetWrap = 'repeat' | 'mirror-repeat' | 'clamp-to-edge';
type AssetFilter = 'nearest' | 'linear';

type AssetSampler = {
  readonly wrapU: AssetWrap;
  readonly wrapV: AssetWrap;
  readonly magFilter: AssetFilter;
  readonly minFilter: AssetFilter;
  /** `none` always uses the original size of the image */
  readonly mipmapFilter: AssetFilter | 'none';
};

type AssetTexture = {
  readonly image: AssetImage;
  readonly sampler: AssetSampler;
};

/**
 * - `opaque`: ignores alpha
 * - `mask`: draws only where alpha is `alphaCutoff` or more
 * - `blend`: mixes with what is behind
 */
type AlphaMode = 'opaque' | 'mask' | 'blend';

type AssetMaterial = {
  /** Multiplied by the texture */
  readonly baseColor: Color;
  readonly baseColorTexture: AssetTexture | null;
  readonly alphaMode: AlphaMode;
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
};

type AssetIndices = {
  readonly buffer: AssetBuffer;
  readonly format: GPUIndexFormat;
  readonly count: number;
};

/** A list of triangles with one material. The attributes are tightly packed floats. */
type AssetPrimitive = {
  /** 3 floats for each vertex */
  readonly positions: AssetBuffer;
  /** 3 floats for each vertex */
  readonly normals: AssetBuffer;
  /** 2 floats for each vertex */
  readonly uvs: AssetBuffer;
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

const collectPrimitives = (nodes: readonly AssetNode[], primitives: Set<AssetPrimitive>): Set<AssetPrimitive> => {
  for (const {mesh, children} of nodes) {
    mesh?.primitives.forEach((primitive) => primitives.add(primitive));
    collectPrimitives(children, primitives);
  }
  return primitives;
};

/** Static data of a model, shared by its instances */
class AssetPack {
  readonly roots: readonly AssetNode[];
  /** @internal Each primitive appears once, even if several nodes have it */
  readonly primitives: ReadonlySet<AssetPrimitive>;

  /** @internal */
  constructor(roots: readonly AssetNode[]) {
    this.roots = roots;
    this.primitives = collectPrimitives(roots, new Set());
  }

  instantiate(): ModelInstance {
    return new ModelInstance(this);
  }
}

export {AssetPack};
export type {
  AlphaMode,
  AssetBuffer,
  AssetFilter,
  AssetImage,
  AssetIndices,
  AssetMaterial,
  AssetMesh,
  AssetNode,
  AssetPrimitive,
  AssetSampler,
  AssetTexture,
  AssetWrap,
};
