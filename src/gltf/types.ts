// The parts of glTF 2.0 that are read. Everything in a file may be wrong, so check before use.

type GltfIndex = number;

type GltfAccessor = {
  readonly bufferView?: GltfIndex;
  readonly byteOffset?: number;
  readonly componentType: number;
  readonly normalized?: boolean;
  readonly count: number;
  readonly type: string;
  readonly sparse?: {
    readonly count: number;
    readonly indices: {readonly bufferView: GltfIndex; readonly byteOffset?: number; readonly componentType: number};
    readonly values: {readonly bufferView: GltfIndex; readonly byteOffset?: number};
  };
};

type GltfBufferView = {
  readonly buffer: GltfIndex;
  readonly byteOffset?: number;
  readonly byteLength: number;
  readonly byteStride?: number;
};

type GltfPrimitive = {
  readonly attributes: Readonly<Record<string, GltfIndex>>;
  readonly indices?: GltfIndex;
  readonly material?: GltfIndex;
  readonly mode?: number;
  readonly targets?: readonly unknown[];
};

type GltfNode = {
  readonly children?: readonly GltfIndex[];
  readonly matrix?: readonly number[];
  readonly translation?: readonly [number, number, number];
  /** x, y, z, w */
  readonly rotation?: readonly [number, number, number, number];
  readonly scale?: readonly [number, number, number];
  readonly mesh?: GltfIndex;
};

type GltfTextureInfo = {
  readonly index: GltfIndex;
  readonly texCoord?: number;
};

type GltfMaterial = {
  readonly pbrMetallicRoughness?: {
    readonly baseColorFactor?: readonly [number, number, number, number];
    readonly baseColorTexture?: GltfTextureInfo;
  };
  readonly alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff?: number;
  readonly doubleSided?: boolean;
};

type GltfSampler = {
  readonly magFilter?: number;
  readonly minFilter?: number;
  readonly wrapS?: number;
  readonly wrapT?: number;
};

type GltfImage = {
  readonly uri?: string;
  readonly mimeType?: string;
  readonly bufferView?: GltfIndex;
};

type Gltf = {
  readonly asset: {readonly version: string};
  readonly scene?: GltfIndex;
  readonly scenes?: readonly {readonly nodes?: readonly GltfIndex[]}[];
  readonly nodes?: readonly GltfNode[];
  readonly meshes?: readonly {readonly primitives: readonly GltfPrimitive[]}[];
  readonly materials?: readonly GltfMaterial[];
  readonly textures?: readonly {readonly sampler?: GltfIndex; readonly source?: GltfIndex}[];
  readonly samplers?: readonly GltfSampler[];
  readonly images?: readonly GltfImage[];
  readonly accessors?: readonly GltfAccessor[];
  readonly bufferViews?: readonly GltfBufferView[];
  readonly buffers?: readonly {readonly uri?: string; readonly byteLength: number}[];
  readonly animations?: readonly unknown[];
  readonly skins?: readonly unknown[];
  readonly extensionsUsed?: readonly string[];
  readonly extensionsRequired?: readonly string[];
};

/** Returns an element that the file refers to */
const at = <T>(list: readonly T[] | undefined, index: GltfIndex, name: string): T => {
  const element = list?.[index];
  if (element === undefined) {
    throw new Error(`it refers to ${name}[${index}], which does not exist`);
  }
  return element;
};

export {at};
export type {
  Gltf,
  GltfAccessor,
  GltfBufferView,
  GltfImage,
  GltfIndex,
  GltfMaterial,
  GltfNode,
  GltfPrimitive,
  GltfSampler,
};
