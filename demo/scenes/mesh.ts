import {GltfLoader, type AssetPack} from '../../src/index.ts';

type MeshOptions = {
  /** x, y and z of three vertices for each triangle */
  readonly positions: readonly number[];
  /** u and v of each vertex */
  readonly uvs?: readonly number[];
  readonly color: readonly [number, number, number, number];
  readonly alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly texture?: string;
};

const toBase64 = (values: Float32Array): string => {
  let text = '';
  for (const byte of new Uint8Array(values.buffer)) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
};

/** A double-sided mesh made in code, as a glTF file because the library has no other way to make one */
const loadMesh = ({positions, uvs, color, alphaMode = 'OPAQUE', texture}: MeshOptions): Promise<AssetPack | null> => {
  const count = positions.length / 3;
  const data = Float32Array.from([...positions, ...(uvs ?? [])]);
  const attributes = uvs ? {POSITION: 0, TEXCOORD_0: 1} : {POSITION: 0};
  const baseColorTexture = texture ? {index: 0} : undefined;
  const uvAccessor = {bufferView: 0, byteOffset: positions.length * 4, componentType: 5126, count, type: 'VEC2'};
  const gltf = {
    asset: {version: '2.0'},
    nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes, material: 0}]}],
    materials: [{pbrMetallicRoughness: {baseColorFactor: color, baseColorTexture}, alphaMode, doubleSided: true}],
    textures: texture ? [{source: 0}] : [],
    images: texture ? [{uri: texture}] : [],
    accessors: [{bufferView: 0, componentType: 5126, count, type: 'VEC3'}, ...(uvs ? [uvAccessor] : [])],
    bufferViews: [{buffer: 0, byteLength: data.byteLength}],
    buffers: [{uri: `data:application/octet-stream;base64,${toBase64(data)}`, byteLength: data.byteLength}],
  };
  return GltfLoader.load(`data:application/json,${encodeURIComponent(JSON.stringify(gltf))}`);
};

export {loadMesh};
export type {MeshOptions};
