import {afterEach, beforeEach, expect, spyOn, test, type Mock} from 'bun:test';
import {Quaternion, Vector3} from 'mathue';
import {GltfLoader, Transform} from '../src/index.ts';
import {applyChannel} from '../src/asset/AssetAnimation.ts';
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

const MAT4_MOVE = (x: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];

/** A triangle whose skin is skins[1] and whose joints are nodes[2] and nodes[3] */
const loadSkinned = (change: {joints?: number[]; jointIndices?: number[]; weights?: number[]; animations?: object[]} = {}) => {
  const {joints = [2, 3], jointIndices = [0, 1, 9, 9, 1, 0, 0, 0, 0, 0, 0, 0], weights = [1, 3, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]} = change;
  const builder = createBuilder();
  const attributes = {
    POSITION: builder.add(QUAD.slice(0, 9), FLOAT, 'VEC3', 3),
    JOINTS_0: builder.add(Uint8Array.from(jointIndices), UNSIGNED_BYTE, 'VEC4', 3),
    WEIGHTS_0: builder.add(Float32Array.from(weights), FLOAT, 'VEC4', 3),
  };
  const inverseBindMatrices = builder.add(Float32Array.from([...MAT4_MOVE(-1), ...MAT4_MOVE(-2)]), FLOAT, 'MAT4', 2);
  const times = builder.add(Float32Array.of(1, 2, 4), FLOAT, 'SCALAR', 3);
  const translations = builder.add(Float32Array.of(0, 0, 0, 10, 0, 0, 20, 0, 0), FLOAT, 'VEC3', 3);
  const half = Math.SQRT1_2;
  // x, y, z, w: 90 degrees around the z axis, and back
  const rotations = builder.add(Float32Array.of(0, 0, 0, 1, 0, 0, half, half, 0, 0, 0, 1), FLOAT, 'VEC4', 3);
  const tangents = Array(3).fill(99);
  const splines = builder.add(Float32Array.from([1, 2, 3].flatMap((x) => [...tangents, x, 0, 0, ...tangents])), FLOAT, 'VEC3', 9);
  const animate = (name: string, node: number, path: string, output: number, interpolation?: string) => {
    return {name, channels: [{sampler: 0, target: {node, path}}], samplers: [{input: times, output, interpolation}]};
  };
  return load(builder, {
    nodes: [{mesh: 0, skin: 1}, {children: [2]}, {children: [3], translation: [1, 0, 0]}, {translation: [1, 0, 0]}],
    meshes: [{primitives: [{attributes}]}],
    skins: [{joints: [3]}, {joints, inverseBindMatrices}],
    animations: change.animations ?? [
      animate('Move', 2, 'translation', translations),
      animate('Step', 2, 'translation', translations, 'STEP'),
      animate('Turn', 3, 'rotation', rotations),
      animate('Spline', 2, 'translation', splines, 'CUBICSPLINE'),
      animate('Move', 2, 'translation', translations),
    ],
  });
};

test('a skin is connected to its joints, and the weights add up to 1', async () => {
  const pack = await loadSkinned();
  const [{skin}, root] = pack!.roots;
  const [first] = root.children;
  expect(skin!.joints).toEqual([first, first.children[0]]);
  expect(skin!.joints[0]).toBe(first);
  expect(skin!.inverseBindMatrices.map(({elements}) => elements[12])).toEqual([-1, -2]);

  const {skinning} = [...pack!.primitives][0];
  // joints without a weight are 0, and a vertex without weights follows the first joint
  expect(floats(skinning!.joints)).toEqual([0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  expect(floats(skinning!.weights)).toEqual([0.25, 0.75, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  expect(skinning!.jointCount).toBe(2);
});

test('an animation gives the pose at any time', async () => {
  const pack = await loadSkinned();
  expect(pack!.animationNames).toEqual(['Move', 'Step', 'Turn', 'Spline', 'Move#4']);
  expect(pack!.getAnimationDuration('Move')).toBe(4);
  expect(lastWarning()).toContain('CUBICSPLINE');

  const instance = pack!.instantiate();
  const [first, second] = instance.skins[0].joints;
  const positionAt = (name: string, seconds: number): number => {
    instance.applyAnimation(name, seconds);
    return first.transform.position.x;
  };
  expect([-5, 0, 1, 1.5, 2, 3, 4, 100].map((seconds) => positionAt('Move', seconds))).toEqual([0, 0, 0, 5, 10, 15, 20, 20]);
  expect([1.9, 2, 3.9, 4].map((seconds) => positionAt('Step', seconds))).toEqual([0, 10, 10, 20]);
  expect([1, 1.5, 4].map((seconds) => positionAt('Spline', seconds))).toEqual([1, 1.5, 3]);

  // the previous animation leaves nothing behind
  expect(positionAt('Turn', 1.5)).toBe(1);
  const {a, b, c, d} = second.transform.rotation;
  expect([a, b, c, d].map((value) => Number(value.toFixed(4)))).toEqual([0.9239, 0, 0, 0.3827]);
});

test('rotations are interpolated like mathue does', () => {
  const rotations = [[0, 1], [0, 3.1], [0.5, 0.50001], [-2, 2], [0, 6]].map((angles) => angles.map((angle) => {
    return Quaternion.fromAxisAndAngle(new Vector3(0.6, 0, 0.8), angle);
  }));
  for (const [from, to] of rotations) {
    for (const t of [0.1, 0.5, 0.9]) {
      const transform = new Transform();
      const values = Float32Array.of(from.a, from.b, from.c, from.d, to.a, to.b, to.c, to.d);
      const node = {transform, children: []};
      applyChannel({node, property: 'rotation', times: Float32Array.of(2, 3), values, isStep: false}, 2 + t, transform);
      const expected = from.clone().slerp(to, t);
      transform.rotation.elements.forEach((value, i) => expect(value).toBeCloseTo(expected.elements[i], 5));
    }
  }
});

test('a blend mixes the current pose with another animation', async () => {
  const pack = await loadSkinned();
  const instance = pack!.instantiate();
  const [first, second] = instance.skins[0].joints;
  const blend = (weight: number): number[] => {
    instance.applyAnimation('Move', 4);
    instance.blendAnimation('Turn', 2, weight);
    const {a, d} = second.transform.rotation;
    return [first.transform.position.x, 2 * Math.atan2(d, a) * 180 / Math.PI].map((value) => Math.round(value * 1000) / 1000);
  };
  // `Move` puts the first joint at 20. `Turn` does not move it, so it is at its original 1, and turns the second by 90 degrees.
  expect([0, 0.25, 0.5, 1].map(blend)).toEqual([[20, 0], [15.25, 22.5], [10.5, 45], [1, 90]]);

  instance.applyAnimation('Move', 4);
  for (const weight of [-0.1, 1.1, NaN]) {
    expect(() => instance.blendAnimation('Turn', 2, weight)).toThrow('from 0 to 1');
  }
  expect(() => instance.blendAnimation('Walk', 2, 0.5)).toThrow('Move, Step, Turn');
  expect(first.transform.position.x).toBe(20);
});

test('instances do not share their poses, and mistakes in an animation throw', async () => {
  const pack = await loadSkinned();
  const [moved, still] = [pack!.instantiate(), pack!.instantiate()];
  moved.applyAnimation('Move', 4);
  expect(still.skins[0].joints[0].transform.position.x).toBe(1);
  expect(() => moved.applyAnimation('Walk', 0)).toThrow('Move, Step, Turn');
  expect(() => moved.applyAnimation('Move', 1 % 0)).toThrow('NaN');
});

test.each([
  ['a joint outside the scene', {joints: [2, 7]}, 'nodes[7]'],
  ['a mesh with more joints than its skin', {jointIndices: [5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]}, 'skins[1] does not have'],
  // accessor 4 has 3 times, and accessor 7 has 9 values, because it is for CUBICSPLINE
  ['an animation with too few values', {animations: [{channels: [{sampler: 0, target: {node: 2, path: 'translation'}}], samplers: [{input: 4, output: 7}]}]}, 'different numbers'],
])('%s returns null with the reason', async (_, change, reason) => {
  const pack = await loadSkinned(change);
  expect(pack).toBeNull();
  expect(lastWarning()).toContain(reason);
});
