import {expect, test} from 'bun:test';
import {Vector2, Vector3} from 'mathue';
import {BoxFactory, Color, ComputeShader, DirectionalLight, PerspectiveCamera, ShaderRenderer, type StorageFields} from '../src/index.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');
const Item = {position: 'vec3f', size: 'f32', uv: 'vec2f'} as const;
const CODE = 'fn compute(index: u32) { items[index].size = gs_uniforms.time; }';
const SHADER = {uniforms: {time: 'f32'}, buffers: {items: {fields: Item, access: 'write'}}, code: CODE} as const;
const LIGHT = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});

const setup = (options = {}) => {
  const fake = createFakeGpu(options);
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const passOptions = {target: fake.gpu.createCanvasTarget(fake.canvas), camera, light: LIGHT};
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  return {...fake, passOptions, box, items: fake.gpu.createStorageBuffer({fields: Item, count: 1000})};
};

test('init() fills the items, laid out as WGSL does', () => {
  const {gpu} = createFakeGpu();
  const buffer = gpu.createStorageBuffer({
    fields: Item, count: 2, init: (i) => ({position: new Vector3(i, 2, 3), size: 4, uv: new Vector2(5, 6)}),
  });
  const {mapped} = buffer.buffer as unknown as {mapped: ArrayBuffer};
  expect([...new Float32Array(mapped)]).toEqual([0, 2, 3, 4, 5, 6, 0, 0, 1, 2, 3, 4, 5, 6, 0, 0]);
});

test('mistakes in a storage buffer throw', () => {
  const {gpu, items} = setup();
  const create = (fields: StorageFields, count: number) => () => gpu.createStorageBuffer({fields, count});
  expect(create(Item, 0)).toThrow('count is 0');
  expect(create(Item, 1.5)).toThrow('count is 1.5');
  expect(create(Item, 2 ** 22 + 1)).toThrow('from 1 to 4194304');
  expect(create({}, 1)).toThrow('fields is empty');
  // @ts-expect-error
  expect(create({tint: 'color'}, 1)).toThrow('a field can not be "color"');
  // @ts-expect-error
  expect(() => gpu.createStorageBuffer({fields: Item, count: 1, init: () => ({size: 1})})).toThrow('init().position is missing. Give a Vector3.');

  gpu.beginFrame();
  expect(() => items.dispose()).toThrow('a frame is in progress');
});

test('each compute has its own count and uniforms, and enough groups', async () => {
  const {gpu, items, callsOf} = setup();
  const shader = await ComputeShader.create(gpu, SHADER);
  const frame = gpu.beginFrame();
  for (const [count, time] of [[1, 10], [64, 20], [65, 30], [0, 40]]) {
    frame.compute(shader, {count, uniforms: {time}, buffers: {items}});
  }
  frame.submit();
  expect(callsOf('compute.dispatchWorkgroups')).toEqual([[1], [1], [2], [0]]);
  const [[, , data]] = callsOf('writeBuffer').filter(([buffer]) => buffer.descriptor.label === 'gpusophila uniforms');
  expect([0, 64, 128, 192].map((start) => [data[start], data[start + 1]])).toEqual([[1, 10], [64, 20], [65, 30], [0, 40]]);
  // the same buffers share a bind group
  expect(new Set(callsOf('compute.setBindGroup').map(([, bindGroup]) => bindGroup)).size).toBe(1);
  expect(callsOf('compute.setBindGroup').every(([, , offsets]) => offsets.length === 1)).toBe(true);
});

test('mistakes in a compute shader throw', async () => {
  const {gpu} = setup();
  const create = (options: object) => ComputeShader.create(gpu, {...SHADER, ...options});
  await expect(create({code: 'fn main() {}'})).rejects.toThrow('the compute code must have a function of this form: fn compute(index: u32)');
  await expect(create({code: `${CODE}\n@group(0) @binding(9) var a: sampler;`})).rejects.toThrow('ComputeShader.create(): the compute code, line 2');
  await expect(create({buffers: {items: {fields: Item, access: 'read'}}})).rejects.toThrow('the results would be lost');
  await expect(create({buffers: {items: {fields: Item, access: 'readwrite'}, b: SHADER.buffers.items}})).rejects.toThrow('must be "read" or "write"');
  await expect(create({buffers: {gs_items: SHADER.buffers.items}})).rejects.toThrow('"gs_items" can not be a name');
  await expect(create({buffers: {items: {fields: {}, access: 'write'}}})).rejects.toThrow('buffers.items.fields is empty');
  const nine = Object.fromEntries(Array.from({length: 9}, (_, i) => [`b${i}`, SHADER.buffers.items]));
  await expect(create({buffers: nine})).rejects.toThrow('there are 9 buffers, but this GPU allows 8');

  const readable = Object.fromEntries(Object.entries(nine).slice(0, 7).map(([name]) => [name, {fields: Item, access: 'read'} as const]));
  await expect(ShaderRenderer.create(gpu, {buffers: readable})).rejects.toThrow('this GPU allows 6');
  // @ts-expect-error
  await expect(ShaderRenderer.create(gpu, {buffers: SHADER.buffers})).rejects.toThrow('a renderer can only read buffers');
});

test('mistakes in what a compute shader receives throw', async () => {
  const {gpu, items, passOptions} = setup();
  const shader = await ComputeShader.create(gpu, SHADER);
  const frame = gpu.beginFrame();
  const good = {count: 1000, uniforms: {time: 0}, buffers: {items}};
  const other = gpu.createStorageBuffer({fields: {size: 'f32'}, count: 1000});
  // @ts-expect-error
  expect(() => frame.compute(shader, {count: 1, buffers: {items}})).toThrow('ComputeShader: uniforms.time is missing');
  // @ts-expect-error
  expect(() => frame.compute(shader, {count: 1, uniforms: {time: 0}})).toThrow('buffers.items is missing');
  // @ts-expect-error
  expect(() => frame.compute(shader, {...good, buffers: {items: other}})).toThrow('has the fields {size: f32}, but the shader declares {position: vec3f, size: f32, uv: vec2f}');
  expect(() => frame.compute(shader, {...good, count: 1001})).toThrow('the largest of the buffers has only 1000 items');
  expect(() => frame.compute(shader, {...good, count: -1})).toThrow('count is -1');
  expect(() => frame.compute(shader, {...good, buffers: {items: createFakeGpu().gpu.createStorageBuffer({fields: Item, count: 1000})}})).toThrow('another Gpu');

  const two = await ComputeShader.create(gpu, {
    buffers: {from: {fields: Item, access: 'read'}, to: {fields: Item, access: 'write'}}, code: 'fn compute(index: u32) { to[index] = from[index]; }',
  });
  expect(() => frame.compute(two, {count: 1, buffers: {from: items, to: items}})).toThrow('are the same buffer');
  frame.compute(two, {count: 1, buffers: {from: gpu.createStorageBuffer({fields: Item, count: 1}), to: items}});

  const pass = frame.beginPass(passOptions);
  expect(() => frame.compute(shader, good)).toThrow('the previous pass has not ended');
  pass.end();
  frame.submit();
  expect(() => frame.compute(shader, good)).toThrow('already been submitted');
  items.dispose();
  expect(() => gpu.beginFrame().compute(shader, good)).toThrow('buffers.items has already been disposed');
});

test('copies take one draw call, which tells their record', async () => {
  const {gpu, box, items, passOptions, callsOf} = setup();
  const renderer = await ShaderRenderer.create(gpu, {buffers: {items: {fields: Item, access: 'read'}}});
  const frame = gpu.beginFrame();
  const pass = frame.beginPass(passOptions);
  renderer.draw(pass, [box, box], {buffers: {items}});
  renderer.drawCopies(pass, box, {count: 1000, buffers: {items}});
  renderer.drawCopies(pass, box, {count: 0, buffers: {items}});
  expect(callsOf('drawIndexed')).toEqual([[36, 2, 0, 0, 0], [36, 1000, 0, 0, 2 * 2 ** 22]]);
  const copies = callsOf('createRenderPipeline').map(([{vertex, fragment}]) => [vertex, fragment].map(({constants}) => constants.gs_internal_HAS_COPIES));
  expect(copies).toEqual([[0, 0], [1, 1]]);

  // @ts-expect-error the buffers are missing
  expect(() => renderer.draw(pass, [box])).toThrow('buffers.items is missing');
  expect(() => renderer.drawCopies(pass, box, {count: 1001, buffers: {items}})).toThrow('the largest of the buffers has only 1000');
  const plain = await ShaderRenderer.create(gpu);
  expect(() => plain.drawCopies(pass, box, {count: 2 ** 22 + 1})).toThrow('from 0 to 4194304');
});

test('light that is added hides nothing and casts no shadow', async () => {
  const {gpu, box, passOptions, callsOf} = setup();
  const renderer = await ShaderRenderer.create(gpu, {alphaMode: 'add'});
  const frame = gpu.beginFrame();
  const shadowPass = frame.beginShadowPass({target: gpu.createShadowMap(), light: LIGHT, center: Vector3.zero(), radius: 1});
  renderer.draw(shadowPass, [box]);
  renderer.drawCopies(shadowPass, box, {count: 2});
  shadowPass.end();
  expect(callsOf('drawIndexed')).toHaveLength(0);
  renderer.draw(frame.beginPass(passOptions), [box]);
  const [[{depthStencil}]] = callsOf('createRenderPipeline');
  expect(depthStencil.depthWriteEnabled).toBe(false);
});

test('nothing is computed after the device is lost, and dispose() frees the buffers', async () => {
  const {gpu, items, loseDevice, callsOf} = setup();
  const shader = await ComputeShader.create(gpu, SHADER);
  await loseDevice('unknown');
  const frame = gpu.beginFrame();
  frame.compute(shader, {count: 1, uniforms: {time: 0}, buffers: {items}});
  frame.submit();
  expect(callsOf('compute.dispatchWorkgroups')).toHaveLength(0);
  gpu.dispose();
  expect(items.isDisposed).toBe(true);
});
