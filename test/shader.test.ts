import {expect, test} from 'bun:test';
import {Matrix4, Vector2, Vector3, Vector4} from 'mathue';
import {BoxFactory, Color, DirectionalLight, PerspectiveCamera, ShaderRenderer} from '../src/index.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');
const VERTEX = 'fn moveVertex(vertex: gs_Vertex) -> gs_Vertex { return vertex; }';
const FRAGMENT = 'fn shade(surface: gs_Surface) -> gs_Output { return gs_createOutput(surface); }';

const setup = (...options: Parameters<typeof createFakeGpu>) => {
  const fake = createFakeGpu(...options);
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass({target: fake.gpu.createCanvasTarget(fake.canvas), camera, light});
  return {...fake, frame, pass, box: BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate()};
};

test('each draw has its own uniforms, laid out as WGSL does', async () => {
  const {gpu, frame, pass, box, callsOf} = setup();
  const renderer = await ShaderRenderer.create(gpu, {
    uniforms: {a: 'f32', b: 'vec3f', c: 'f32', d: 'vec2f', e: 'vec4f', f: 'color', g: 'mat4x4f'}, vertex: VERTEX,
  });
  const values = {
    b: new Vector3(2, 3, 4), c: 5, d: new Vector2(6, 7), e: new Vector4(8, 9, 10, 11), f: Color.linear(0.25, 0.5, 0.75, 1), g: Matrix4.identity(),
  };
  renderer.draw(pass, [box], {uniforms: {a: 1, ...values}});
  renderer.draw(pass, [box], {uniforms: {a: 100, ...values}});
  pass.end();
  frame.submit();

  expect(callsOf('setBindGroup').filter(([index]) => index === 3).map(([, , offsets]) => offsets.length)).toEqual([1, 1]);
  const [[, , data]] = callsOf('writeBuffer').filter(([buffer]) => buffer.descriptor.label === 'gpusophila uniforms');
  expect([...data.slice(0, 20)]).toEqual([1, 0, 0, 0, 2, 3, 4, 5, 6, 7, 0, 0, 8, 9, 10, 11, 0.25, 0.5, 0.75, 1]);
  expect([...data.slice(20, 36)]).toEqual([...Matrix4.identity().elements]);
  expect([data[64], data[68]]).toEqual([100, 2]);
});

test('a mistake in the uniforms is a type error, and throws', async () => {
  const {gpu, pass, box} = setup();
  const renderer = await ShaderRenderer.create(gpu, {uniforms: {time: 'f32', tint: 'color', offset: 'vec3f'}});
  const good = {time: 0, tint: WHITE, offset: Vector3.zero()};
  // @ts-expect-error the uniforms are missing
  expect(() => renderer.draw(pass, [box])).toThrow('uniforms.time is missing');
  // @ts-expect-error
  expect(() => renderer.draw(pass, [box], {uniforms: {time: 0, tint: WHITE}})).toThrow('uniforms.offset is missing. Give a Vector3.');
  // @ts-expect-error
  expect(() => renderer.draw(pass, [box], {uniforms: {...good, tint: '#fff'}})).toThrow('uniforms.tint is not a valid value. Give a Color.');
  // @ts-expect-error
  expect(() => renderer.draw(pass, [box], {uniforms: {...good, offset: new Vector4(0, 0, 0, 0)}})).toThrow('Give a Vector3');
  expect(() => renderer.draw(pass, [box], {uniforms: {...good, time: NaN}})).toThrow('uniforms.time is not a valid value');
  expect(() => renderer.draw(pass, [box], {uniforms: {...good, offset: new Vector3(0, NaN, 0)}})).toThrow('uniforms.offset');

  // @ts-expect-error
  await expect(ShaderRenderer.create(gpu, {uniforms: {time: 'float'}})).rejects.toThrow('uniforms.time has the unknown type "float"');
  await expect(ShaderRenderer.create(gpu, {uniforms: {'my time': 'f32'}})).rejects.toThrow('"my time" can not be the name');

  const plain = await ShaderRenderer.create(gpu, {fragment: FRAGMENT});
  plain.draw(pass, [box]);
  plain.dispose();
  expect(() => plain.draw(pass, [box])).toThrow('shaderRenderer.draw(): the renderer has already been disposed.');
});

test.each([
  ['a binding', '@group(3) @binding(1) var<uniform> mine: f32;', 'do not write @group and @binding'],
  ['an internal name', 'fn f() -> vec4f { return gs_internal_pass.eye; }', 'may change at any time'],
  ['a function of the library', 'fn gs_mine() {}', 'belong to the library'],
  ['a variable of the library', 'var<private> gs_mine: f32;', 'belong to the library'],
  ['a list of members', 'fn f() -> gs_Output { return gs_Output(vec4f(1.0)); }', 'may get new members'],
  ['an empty struct', 'fn f() { var output: gs_Output; }', 'may get new members'],
  ['an override', 'override size: f32;', 'do not use override'],
])('%s throws, because it would break later', async (_, code, message) => {
  const {gpu} = setup();
  const create = (extra: string) => ShaderRenderer.create(gpu, {fragment: `${FRAGMENT}\n/* a\n b */ ${extra}`});
  await expect(create(code)).rejects.toThrow(message);
  await expect(create(code)).rejects.toThrow('the fragment code, line 3:');
  // comments are not code
  await create(`// ${code}`);
});

test('code without its function throws, and so does what WebGPU reports, with the line of the user', async () => {
  const {gpu} = setup();
  await expect(ShaderRenderer.create(gpu, {vertex: FRAGMENT})).rejects.toThrow('fn moveVertex(vertex: gs_Vertex) -> gs_Vertex');
  await expect(ShaderRenderer.create(gpu, {fragment: 'fn shade(uv: vec2f) -> vec4f {}'})).rejects.toThrow('fn shade(surface: gs_Surface) -> gs_Output');

  const createAt = (lineNum: number) => {
    const broken = setup({}, [{type: 'warning', lineNum: 1, message: 'warning'}, {type: 'error', lineNum, message: 'oops'}]);
    return ShaderRenderer.create(broken.gpu, {vertex: `// first\n${VERTEX}`, fragment: `${FRAGMENT}\n// last`});
  };
  await expect(createAt(2)).rejects.toThrow(`the vertex code, line 2:\n  ${VERTEX}\noops`);
  await expect(createAt(4)).rejects.toThrow('the fragment code, line 2:\n  // last\noops');
  await expect(createAt(5)).rejects.toThrow('the code that the library made from yours: oops');
});

test('alphaMode of the renderer decides what casts a shadow', async () => {
  for (const [alphaMode, count] of [['opaque', 1], ['mask', 1], ['blend', 0]] as const) {
    const {gpu, box, pass, frame, callsOf} = setup();
    pass.end();
    const renderer = await ShaderRenderer.create(gpu, {alphaMode});
    const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
    const shadowPass = frame.beginShadowPass({target: gpu.createShadowMap(), light, center: Vector3.zero(), radius: 1});
    renderer.draw(shadowPass, [box]);
    expect(callsOf('drawIndexed')).toHaveLength(count);
  }
});

test('nothing happens after the device is lost', async () => {
  const {gpu, pass, box, loseDevice, callsOf} = setup({onLost: () => {}});
  const renderer = await ShaderRenderer.create(gpu, {uniforms: {time: 'f32'}});
  await loseDevice('unknown');
  renderer.draw(pass, [box], {uniforms: {time: 0}});
  expect(callsOf('drawIndexed')).toHaveLength(0);
});
