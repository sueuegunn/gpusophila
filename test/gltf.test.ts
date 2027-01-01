import {afterEach, beforeEach, expect, spyOn, test, type Mock} from 'bun:test';
import {GltfLoader} from '../src/index.ts';
import type {AssetBuffer, AssetPrimitive} from '../src/asset/AssetPack.ts';

const FLOAT = 5126;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;
const SHORT = 5122;

let warning: Mock<typeof console.warn>;
beforeEach(() => {
  warning = spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warning.mockRestore();
});
const lastWarning = (): string => String(warning.mock.lastCall?.[0]);

/** Collects arrays in one buffer, like most exporters do */
const createBuilder = () => {
  const bytes: number[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const addView = (array: ArrayBufferView, extra = {}): number => {
    while (bytes.length % 4 !== 0) {
      bytes.push(0xff);
    }
    bufferViews.push({buffer: 0, byteOffset: bytes.length, byteLength: array.byteLength, ...extra});
    bytes.push(...new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    return bufferViews.length - 1;
  };
  const add = (array: ArrayBufferView, componentType: number, type: string, count: number, extra = {}, view = {}): number => {
    accessors.push({bufferView: addView(array, view), componentType, type, count, ...extra});
    return accessors.length - 1;
  };
  return {add, addView, accessors, build: () => ({bytes: Uint8Array.from(bytes), bufferViews, accessors})};
};

const toGlb = (json: object, binary: Uint8Array): ArrayBuffer => {
  const pad = (data: Uint8Array, filler: number) => {
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4).fill(filler);
    padded.set(data);
    return padded;
  };
  const chunks = [[0x4e4f534a, pad(new TextEncoder().encode(JSON.stringify(json)), 0x20)], [0x004e4942, pad(binary, 0)]] as const;
  const length = 12 + chunks.reduce((sum, [, data]) => sum + 8 + data.length, 0);
  const file = new Uint8Array(length);
  const view = new DataView(file.buffer);
  [0x46546c67, 2, length].forEach((value, i) => view.setUint32(i * 4, value, true));
  let offset = 12;
  for (const [type, data] of chunks) {
    view.setUint32(offset, data.length, true);
    view.setUint32(offset + 4, type, true);
    file.set(data, offset + 8);
    offset += 8 + data.length;
  }
  return file.buffer;
};

const load = (builder: ReturnType<typeof createBuilder>, gltf: object, options = {}) => {
  const {bytes, bufferViews, accessors} = builder.build();
  const json = {asset: {version: '2.0'}, buffers: [{byteLength: bytes.length}], bufferViews, accessors, ...gltf};
  return GltfLoader.load('https://example.com/models/model.glb', {loadBinary: async () => toGlb(json, bytes), ...options});
};

const loadPrimitive = async (builder: ReturnType<typeof createBuilder>, primitive: object, gltf = {}): Promise<AssetPrimitive> => {
  const pack = await load(builder, {nodes: [{mesh: 0}], meshes: [{primitives: [primitive]}], ...gltf});
  if (!pack) {
    throw new Error(lastWarning());
  }
  return [...pack.primitives][0];
};

const floats = ({data}: AssetBuffer): number[] => [...new Float32Array(data.buffer)];
const indicesOf = ({indices}: AssetPrimitive): number[] => {
  return [...(indices.format === 'uint16' ? new Uint16Array(indices.buffer.data.buffer) : new Uint32Array(indices.buffer.data.buffer))];
};

const QUAD = Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0);
const QUAD_NORMALS = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);

test('indices are read from their own position in a buffer shared with the vertices', async () => {
  const builder = createBuilder();
  const POSITION = builder.add(QUAD, FLOAT, 'VEC3', 4);
  const NORMAL = builder.add(QUAD_NORMALS, FLOAT, 'VEC3', 4);
  // 8 bits, which WebGPU does not accept
  const indices = builder.add(Uint8Array.of(99, 0, 1, 2, 0, 2, 3), UNSIGNED_BYTE, 'SCALAR', 6, {byteOffset: 1});
  const primitive = await loadPrimitive(builder, {attributes: {POSITION, NORMAL}, indices});
  expect(indicesOf(primitive)).toEqual([0, 1, 2, 0, 2, 3]);
  expect(primitive.indices.format).toBe('uint16');
  expect(floats(primitive.positions)).toEqual([...QUAD]);
  expect(floats(primitive.uvs)).toEqual(Array(8).fill(0));
});

test('interleaved and normalized integers become plain floats', async () => {
  const builder = createBuilder();
  // x, y, z and padding for each vertex
  const quantized = Int16Array.of(0, 0, 0, 7, 32767, 0, 0, 7, 0, -32768, 0, 7);
  const POSITION = builder.add(quantized, SHORT, 'VEC3', 3, {normalized: true}, {byteStride: 8});
  const TEXCOORD_0 = builder.add(Uint16Array.of(0, 0, 65535, 0, 0, 65535), UNSIGNED_SHORT, 'VEC2', 3, {normalized: true});
  const primitive = await loadPrimitive(builder, {attributes: {POSITION, TEXCOORD_0}}, {extensionsRequired: ['KHR_mesh_quantization']});
  expect(floats(primitive.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, -1, 0]);
  expect(floats(primitive.uvs)).toEqual([0, 0, 1, 0, 0, 1]);
});

test('sparse values replace those of the accessor', async () => {
  const builder = createBuilder();
  const POSITION = builder.add(QUAD.slice(0, 9), FLOAT, 'VEC3', 3, {
    sparse: {
      count: 1,
      indices: {bufferView: builder.addView(Uint8Array.of(1)), componentType: UNSIGNED_BYTE},
      values: {bufferView: builder.addView(Float32Array.of(5, 6, 7))},
    },
  });
  const primitive = await loadPrimitive(builder, {attributes: {POSITION}});
  expect(floats(primitive.positions)).toEqual([0, 0, 0, 5, 6, 7, 1, 1, 0]);
});

test('a mesh without normals gets flat ones, and its faces stop sharing vertices', async () => {
  const builder = createBuilder();
  const POSITION = builder.add(Float32Array.of(0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2), FLOAT, 'VEC3', 4);
  const indices = builder.add(Uint16Array.of(0, 1, 2, 0, 2, 3), UNSIGNED_SHORT, 'SCALAR', 6);
  const primitive = await loadPrimitive(builder, {attributes: {POSITION}, indices});
  expect(floats(primitive.normals)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
  expect(indicesOf(primitive)).toEqual([0, 1, 2, 3, 4, 5]);
});

test.each([[5, 'strip', [0, 1, 2, 1, 3, 2]], [6, 'fan', [1, 2, 0, 2, 3, 0]]])('mode %i (%s) becomes a list of triangles', async (mode, _, expected) => {
  const builder = createBuilder();
  const attributes = {POSITION: builder.add(QUAD, FLOAT, 'VEC3', 4), NORMAL: builder.add(QUAD_NORMALS, FLOAT, 'VEC3', 4)};
  expect(indicesOf(await loadPrimitive(builder, {attributes, mode}))).toEqual(expected);
});

test('materials keep their settings, and use the defaults of glTF', async () => {
  const builder = createBuilder();
  const attributes = {POSITION: builder.add(QUAD, FLOAT, 'VEC3', 4), TEXCOORD_1: builder.add(Float32Array.of(0, 1, 2, 3, 4, 5, 6, 7), FLOAT, 'VEC2', 4)};
  const decoded: string[] = [];
  const pack = await load(builder, {
    nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes, material: 0, mode: 5}, {attributes, mode: 5}]}],
    materials: [{
      pbrMetallicRoughness: {baseColorFactor: [0.5, 1, 1, 0.25], baseColorTexture: {index: 0, texCoord: 1}},
      normalTexture: {index: 1}, alphaMode: 'MASK', alphaCutoff: 0.3, doubleSided: true,
    }],
    textures: [{source: 1, sampler: 0}, {source: 0}],
    samplers: [{magFilter: 9728, minFilter: 9729, wrapS: 33071, wrapT: 33648}],
    images: [{uri: 'data:text/plain,normal'}, {uri: 'data:text/plain,color'}],
  }, {decodeImage: async (blob: Blob) => decoded.push(await blob.text())});

  const [first, second] = [...pack!.primitives].map(({material}) => material);
  expect(first).toMatchObject({alphaMode: 'mask', alphaCutoff: 0.3, doubleSided: true, baseColor: {r: 0.5, a: 0.25}});
  expect(first.baseColorTexture!.sampler).toEqual({
    wrapU: 'clamp-to-edge', wrapV: 'mirror-repeat', magFilter: 'nearest', minFilter: 'linear', mipmapFilter: 'none',
  });
  expect(second).toMatchObject({alphaMode: 'opaque', doubleSided: false, baseColor: {r: 1, a: 1}, baseColorTexture: null});
  expect(floats([...pack!.primitives][0].uvs).slice(0, 4)).toEqual([0, 1, 2, 3]);
  expect(decoded).toEqual(['color']);
  expect(lastWarning()).toContain('normalTexture');
});

test('only the nodes of the default scene are read, with their children', async () => {
  const builder = createBuilder();
  const attributes = {POSITION: builder.add(QUAD, FLOAT, 'VEC3', 4)};
  const pack = await load(builder, {
    scene: 1,
    scenes: [{nodes: [2]}, {nodes: [0]}],
    nodes: [
      {children: [1], translation: [1, 2, 3], rotation: [0, 0, 1, 0]},
      {mesh: 0, matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 7, 8, 9, 1]},
      {mesh: 0},
    ],
    meshes: [{primitives: [{attributes, mode: 5}]}],
  });
  expect(pack!.roots).toHaveLength(1);
  const [root] = pack!.roots;
  expect([...root.transform.position.elements]).toEqual([1, 2, 3]);
  // mathue puts the real part first
  expect([...root.transform.rotation.elements]).toEqual([0, 0, 0, 1]);
  expect([...root.children[0].transform.position.elements]).toEqual([7, 8, 9]);
  expect([...root.children[0].transform.scale.elements]).toEqual([2, 2, 2]);
  expect(pack!.instantiate().renderables).toHaveLength(1);
});

test('files next to a .gltf are found from its url', async () => {
  const urls: string[] = [];
  const json = {asset: {version: '2.0'}, buffers: [{uri: 'my%20data.bin', byteLength: 4}]};
  const pack = await GltfLoader.load('https://example.com/models/model.gltf?v=1', {
    loadBinary: async (url) => {
      urls.push(url);
      return new TextEncoder().encode(JSON.stringify(json)).buffer;
    },
  });
  expect(pack).not.toBeNull();
  expect(urls).toEqual(['https://example.com/models/model.gltf?v=1', 'https://example.com/models/my%20data.bin']);
});

test.each([
  ['an unknown extension', {extensionsRequired: ['KHR_draco_mesh_compression']}, 'KHR_draco_mesh_compression'],
  ['lines', {nodes: [{mesh: 0}], meshes: [{primitives: [{attributes: {POSITION: 0}, mode: 1}]}]}, 'lines'],
  ['a missing mesh', {nodes: [{mesh: 9}]}, 'meshes[9]'],
  ['a loop of nodes', {scenes: [{nodes: [0]}], nodes: [{children: [0]}]}, 'own descendant'],
  ['an old version', {asset: {version: '1.0'}}, '1.0'],
  ['too short a buffer', {nodes: [{mesh: 0}], meshes: [{primitives: [{attributes: {POSITION: 0}}]}], buffers: [{byteLength: 4, uri: 'data:,abcd'}]}, 'beyond the end'],
])('%s returns null with the reason', async (_, gltf, reason) => {
  const builder = createBuilder();
  builder.add(QUAD, FLOAT, 'VEC3', 4);
  expect(await load(builder, gltf)).toBeNull();
  expect(lastWarning()).toContain(reason);
});

test('an index beyond the vertices returns null', async () => {
  const builder = createBuilder();
  const POSITION = builder.add(QUAD, FLOAT, 'VEC3', 4);
  const indices = builder.add(Uint8Array.of(0, 1, 4), UNSIGNED_BYTE, 'SCALAR', 3);
  expect(loadPrimitive(builder, {attributes: {POSITION}, indices})).rejects.toThrow('does not exist');
});
