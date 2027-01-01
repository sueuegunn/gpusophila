import {GltfLoader, type AssetPack} from '../../src/index.ts';

type PanelMaterial = {
  readonly color: readonly [number, number, number, number];
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly texture?: string;
};

/** A double-sided square of 2x2, made as a glTF file because only glTF has these materials */
const loadPanel = ({color, alphaMode, texture}: PanelMaterial): Promise<AssetPack | null> => {
  const data = Float32Array.of(-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0);
  const bytes = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
  const baseColorTexture = texture ? {index: 0} : undefined;
  const gltf = {
    asset: {version: '2.0'},
    nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, mode: 5, material: 0}]}],
    materials: [{pbrMetallicRoughness: {baseColorFactor: color, baseColorTexture}, alphaMode, doubleSided: true}],
    textures: texture ? [{source: 0}] : [],
    images: texture ? [{uri: texture}] : [],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 4, type: 'VEC3'},
      {bufferView: 0, byteOffset: 48, componentType: 5126, count: 4, type: 'VEC2'},
    ],
    bufferViews: [{buffer: 0, byteLength: data.byteLength}],
    buffers: [{uri: `data:application/octet-stream;base64,${bytes}`, byteLength: data.byteLength}],
  };
  return GltfLoader.load(`data:application/json,${encodeURIComponent(JSON.stringify(gltf))}`);
};

export {loadPanel};
