import {expect, test} from 'bun:test';
import {Vector2, Vector3, Vector4} from 'mathue';
import {BoxFactory, Color, DirectionalLight, PerspectiveCamera, ShaderRenderer, StandardRenderer, type FramebufferTextures} from '../src/index.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');
const Scene = {depth: 'r32float', normal: 'rgba16float'} as const;
const CLEAR = {depth: 1, normal: new Vector4(0, 0, 0, 0)};
const WRITE = 'fn write(surface: gs_Surface) -> gs_Texels { var texels: gs_Texels; return texels; }';

const setup = (options = {}) => {
  const fake = createFakeGpu(options);
  const {gpu, canvas} = fake;
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
  const target = gpu.createCanvasTarget(canvas);
  const scene = gpu.createFramebuffer({size: target, textures: Scene});
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  return {...fake, camera, scene, box, passOptions: {target, camera, light}};
};

test('mistakes in a framebuffer throw', () => {
  const {gpu, scene} = setup();
  const create = (textures: FramebufferTextures, width = 1) => () => gpu.createFramebuffer({size: {width, height: 1}, textures});
  expect(create({})).toThrow('there are 0 textures');
  // @ts-expect-error
  expect(create({depth: 'depth24plus'})).toThrow('depth has the unknown format "depth24plus"');
  expect(create({gs_depth: 'r32float'})).toThrow('"gs_depth" can not be a name');
  expect(create({a: 'rgba32float', b: 'rgba32float', c: 'r8unorm'})).toThrow('take 33 bytes');
  expect(create({a: 'r32float'}, 0.5)).toThrow('size is 0.5 x 1');
  gpu.beginFrame();
  expect(() => scene.dispose()).toThrow('a frame is in progress');
});

test('clear must have a value for every texture, and is needed for the first picture', () => {
  const {gpu, scene, camera, callsOf, canvas} = setup();
  const begin = (options: object) => () => gpu.beginFrame().beginFramebufferPass({target: scene, camera, ...options}).end();
  const attempt = (options: object, message: string) => {
    expect(begin(options)).toThrow(message);
    // discards the frame
    expect(() => gpu.beginFrame()).toThrow('was not submitted');
  };
  attempt({}, 'no picture to draw over');
  attempt({clear: {depth: 1}}, 'clear.normal is missing. Give a Vector4.');
  attempt({clear: {...CLEAR, depth: NaN}}, 'clear.depth is not a valid value. Give a number.');
  attempt({clear: {...CLEAR, normal: new Vector2(0, 0)}}, 'clear.normal is not a valid value');
  // @ts-expect-error
  const _ = () => gpu.beginFrame().beginFramebufferPass({target: scene, camera, clear: {depth: 1}});

  const frame = gpu.beginFrame();
  frame.beginFramebufferPass({target: scene, camera, clear: CLEAR}).end();
  frame.beginFramebufferPass({target: scene, camera}).end();
  frame.submit();
  const ops = callsOf('beginRenderPass').map(([{colorAttachments}]) => colorAttachments.map(({loadOp, clearValue}: GPURenderPassColorAttachment) => [loadOp, clearValue]));
  expect(ops).toEqual([[['clear', {r: 1, g: 0, b: 0, a: 0}], ['clear', {r: 0, g: 0, b: 0, a: 0}]], [['load', undefined], ['load', undefined]]]);

  // follows the canvas even though no pass draws to it, and its old picture is gone
  const sizes = () => callsOf('createTexture').filter(([{format}]) => format === 'r32float').map(([{size}]) => [size.width, size.height]);
  expect(sizes()).toEqual([[400, 200]]);
  Object.assign(canvas, {clientWidth: 100});
  attempt({}, 'its size has changed');
  expect(sizes()).toEqual([[400, 200], [100, 200]]);
});

test('renderers and passes that do not write the same things throw', async () => {
  const {gpu, scene, camera, box, passOptions, callsOf} = setup();
  const record = await ShaderRenderer.create(gpu, {target: Scene, fragment: WRITE});
  const other = await ShaderRenderer.create(gpu, {target: {depth: 'r16float'}, fragment: WRITE});
  const frame = gpu.beginFrame();
  const pass = frame.beginFramebufferPass({target: scene, camera, clear: CLEAR});
  expect(() => new StandardRenderer(gpu).draw(pass, [box])).toThrow('this pass draws to a framebuffer, but the renderer does not');
  expect(() => other.draw(pass, [box])).toThrow('the framebuffer has {depth: r32float, normal: rgba16float}, but the target of the renderer is {depth: r16float}');
  record.draw(pass, [box]);
  pass.end();
  const [[{fragment}]] = callsOf('createRenderPipeline');
  expect([fragment.entryPoint, fragment.targets]).toEqual(['gs_internal_writeMain', [{format: 'r32float'}, {format: 'rgba16float'}]]);
  expect(() => record.draw(frame.beginPass(passOptions), [box])).toThrow('Use it in a pass of frame.beginFramebufferPass()');

  await expect(ShaderRenderer.create(gpu, {target: Scene})).rejects.toThrow('needs the fragment code');
  await expect(ShaderRenderer.create(gpu, {target: Scene, fragment: WRITE, alphaMode: 'add'})).rejects.toThrow('can not be blended');
  const shade = 'fn shade(surface: gs_Surface) -> gs_Output { return gs_createOutput(surface); }';
  await expect(ShaderRenderer.create(gpu, {target: Scene, fragment: shade})).rejects.toThrow('fn write(surface: gs_Surface) -> gs_Texels');
});

test('mistakes in reading a framebuffer throw', async () => {
  const {gpu, scene, camera, box, passOptions} = setup();
  const reader = await ShaderRenderer.create(gpu, {textures: {scene: Scene}});
  const both = await ShaderRenderer.create(gpu, {textures: {scene: Scene}, target: Scene, fragment: WRITE});
  const textures = {scene};
  const frame = gpu.beginFrame();
  const early = frame.beginPass(passOptions);
  expect(() => reader.draw(early, [box], {textures})).toThrow('nothing was drawn to textures.scene');
  early.end();

  const writing = frame.beginFramebufferPass({target: scene, camera, clear: CLEAR});
  expect(() => both.draw(writing, [box], {textures})).toThrow('can not be read at the same time');
  writing.end();

  const pass = frame.beginPass(passOptions);
  reader.draw(pass, [box], {textures});
  // @ts-expect-error
  expect(() => reader.draw(pass, [box])).toThrow('textures.scene is missing');
  const other = gpu.createFramebuffer({size: {width: 1, height: 1}, textures: {depth: 'r32float'}});
  // @ts-expect-error
  expect(() => reader.draw(pass, [box], {textures: {scene: other}})).toThrow('textures.scene has {depth: r32float}, but the shader declares');
  pass.end();
  frame.submit();
  scene.dispose();
  expect(() => reader.draw(gpu.beginFrame().beginPass(passOptions), [box], {textures})).toThrow('already been disposed');
  const many = Object.fromEntries(Array.from({length: 7}, (_, i) => [`t${i}`, Scene]));
  await expect(ShaderRenderer.create(gpu, {textures: many})).rejects.toThrow('there are 14 textures, but this GPU allows 13');
});

test('a bind group is made again only after the size changes', async () => {
  const {gpu, scene, camera, box, passOptions, callsOf, canvas} = setup();
  const reader = await ShaderRenderer.create(gpu, {textures: {scene: Scene}});
  const draw = () => {
    const frame = gpu.beginFrame();
    frame.beginFramebufferPass({target: scene, camera, clear: CLEAR}).end();
    const pass = frame.beginPass(passOptions);
    reader.draw(pass, [box], {textures: {scene}});
    pass.end();
    frame.submit();
    return callsOf('createBindGroup').filter(([{label}]) => label === 'gpusophila ShaderRenderer').length;
  };
  expect([draw(), draw()]).toEqual([1, 1]);
  Object.assign(canvas, {clientWidth: 100});
  expect([draw(), draw()]).toEqual([2, 2]);
});

test('nothing happens after the device is lost', async () => {
  const {gpu, scene, camera, box, loseDevice, callsOf} = setup();
  const record = await ShaderRenderer.create(gpu, {target: Scene, fragment: WRITE});
  await loseDevice('unknown');
  const frame = gpu.beginFrame();
  const pass = frame.beginFramebufferPass({target: scene, camera, clear: CLEAR});
  record.draw(pass, [box]);
  pass.end();
  frame.submit();
  expect(callsOf('beginRenderPass')).toHaveLength(0);
});
