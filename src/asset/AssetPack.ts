import type {Matrix4} from 'mathue';
import type {Color} from '../Color.ts';
import {fail} from '../log.ts';
import type {AssetAnimation} from './AssetAnimation.ts';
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

/** Which joints move each vertex */
type AssetSkinning = {
  /** 4 floats for each vertex, which are indexes of `AssetSkin.joints` */
  readonly joints: AssetBuffer;
  /** 4 floats for each vertex */
  readonly weights: AssetBuffer;
  /** How many joints a skin must have at least */
  readonly jointCount: number;
};

/** A list of triangles with one material. The attributes are tightly packed floats. */
type AssetPrimitive = {
  /** 3 floats for each vertex */
  readonly positions: AssetBuffer;
  /** 3 floats for each vertex */
  readonly normals: AssetBuffer;
  /** 2 floats for each vertex */
  readonly uvs: AssetBuffer;
  readonly skinning: AssetSkinning | null;
  readonly indices: AssetIndices;
  readonly material: AssetMaterial;
};

type AssetMesh = {
  readonly primitives: readonly AssetPrimitive[];
};

type AssetSkin = {
  /** Nodes of the same pack */
  readonly joints: readonly AssetNode[];
  /** From the model to each joint, in the pose where the mesh was made */
  readonly inverseBindMatrices: readonly Matrix4[];
};

type AssetNode = {
  readonly transform: Transform;
  readonly mesh?: AssetMesh;
  readonly skin?: AssetSkin;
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
  private readonly animations: ReadonlyMap<string, AssetAnimation>;

  /** @internal */
  constructor(roots: readonly AssetNode[], animations: ReadonlyMap<string, AssetAnimation> = new Map()) {
    this.roots = roots;
    this.primitives = collectPrimitives(roots, new Set());
    this.animations = animations;
  }

  get animationNames(): string[] {
    return [...this.animations.keys()];
  }

  /** Returns the length of an animation in seconds */
  getAnimationDuration(name: string): number {
    return this.getAnimation(name).duration;
  }

  /** @internal */
  getAnimation(name: string): AssetAnimation {
    return this.animations.get(name) ?? fail(
      `there is no animation named "${name}". This pack has: ${this.animationNames.join(', ') || 'no animations'}`,
    );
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
  AssetSkin,
  AssetSkinning,
  AssetTexture,
  AssetWrap,
};
