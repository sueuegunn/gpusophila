import {expect, test} from 'bun:test';
import {Vector3, Vector4} from 'mathue';
import {BoxFactory, Color, DirectionalLight, PerspectiveCamera, ScreenShader, ShaderRenderer, StandardRenderer} from '../src/index.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');
const Light = {color: 'rgba16float'} as const;
const SHADE = 'fn shade(pixel: gs_Pixel) -> gs_Output { return gs_createColor(vec3f(pixel.uv, 0.0)); }';
const WRITE = 'fn write(pixel: gs_Pixel) -> gs_Texels { var texels: gs_Texels; return texels; }';

const setup = () => {
  const fake = createFakeGpu();
  const {gpu, canvas} = fake;
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
  const screen = gpu.createCanvasTarget(canvas);
  const picture = gpu.createFramebuffer({size: screen, textures: Light, samples: 4});
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  /** Load operation, samples and format of each color attachment of each pass */
  const getPasses = () => fake.callsOf('beginRenderPass').map(([{colorAttachments}]) => colorAttachments.map(
    ({loadOp, resolveTarget}: GPURenderPassColorAttachment) => `${loadOp}${resolveTarget ? ' resolve' : ''}`,
  ).join());
  return {...fake, camera, light, screen, picture, box, getPasses};
};

test('a framebuffer of one rgba16float can be the target of beginPass()', () => {
  const {gpu, camera, light, picture, screen, box, callsOf, getPasses} = setup();
  const standard = new StandardRenderer(gpu);
  const frame = gpu.beginFrame();
  for (const target of [picture, picture, screen]) {
    const pass = frame.beginPass({target, camera, light});
    standard.draw(pass, [box]);
    pass.end();
  }
  frame.submit();
  // the first pass of a frame clears, as on the screen
  expect(getPasses()).toEqual(['clear resolve', 'load resolve', 'clear resolve']);
  const pipelines = callsOf('createRenderPipeline').map(([{fragment, multisample}]) => [fragment.targets[0].format, multisample.count]);
  expect(pipelines).toEqual([['rgba16float', 4], ['bgra8unorm-srgb', 4]]);
});

test('mistakes in the target of beginPass() throw', () => {
  const {gpu, camera, light, picture, screen} = setup();
  const occlusion = gpu.createAmbientOcclusion(screen);
  const half = gpu.createFramebuffer({size: screen, textures: Light, scale: 0.5});
  const fixed = gpu.createFramebuffer({size: {width: 4, height: 4}, textures: Light});
  const depth = gpu.createFramebuffer({size: screen, textures: {depth: 'r32float'}});
  const two = gpu.createFramebuffer({size: screen, textures: {a: 'rgba16float', b: 'rgba16float'}});
  const frame = gpu.beginFrame();
  // @ts-expect-error
  expect(() => frame.beginPass({target: depth, camera, light})).toThrow('must have only one texture');
  expect(() => frame.beginPass({target: two, camera, light})).toThrow('must have only one texture');
  expect(() => frame.beginPass({target: picture, camera, light, colorMode: 'srgb'})).toThrow('a framebuffer keeps linear colors');
  frame.beginDepthPass({target: occlusion, camera, radius: 1}).end();
  expect(() => frame.beginPass({target: half, camera, light, occlusion})).toThrow('whose scale is not 1');
  expect(() => frame.beginPass({target: fixed, camera, light, occlusion})).toThrow('another canvas target');
  frame.beginPass({target: picture, camera, light, occlusion}).end();
});

test('scale and samples of a framebuffer', () => {
  const {gpu, camera, screen, callsOf} = setup();
  const create = (options: object) => () => gpu.createFramebuffer({size: screen, textures: Light, ...options});
  expect(create({scale: 0})).toThrow('scale is 0');
  expect(create({scale: 2})).toThrow('scale is 2');
  expect(create({scale: NaN})).toThrow('scale is NaN');
  expect(create({scale: 0.5, size: {width: 2, height: 2}})).toThrow('can not be used with a size in pixels');
  expect(create({samples: 2})).toThrow('samples is 2');
  expect(create({samples: 4, textures: {color: 'rgba16float', depth: 'r32float'}})).toThrow('depth has the format "r32float", which can not have MSAA');

  const small = gpu.createFramebuffer({size: screen, textures: {a: 'r8unorm'}, scale: 0.001, samples: 4});
  const frame = gpu.beginFrame();
  frame.beginFramebufferPass({target: small, camera, clear: {a: 0}}).end();
  // 400 x 200 at this scale is less than a pixel
  const textures = callsOf('createTexture').filter(([{label}]) => label.startsWith('gpusophila framebuffer')).map(([{size, format, sampleCount}]) => [size.width, size.height, format, sampleCount]);
  expect(textures).toEqual([[1, 1, 'r8unorm', 1], [1, 1, 'r8unorm', 4], [1, 1, 'depth24plus', 4]]);
});

test('a screen shader draws between passes, and later passes are drawn over it', async () => {
  const {gpu, camera, light, screen, picture, callsOf, getPasses} = setup();
  const fill = await ScreenShader.create(gpu, {target: Light, fragment: WRITE});
  const show = await ScreenShader.create(gpu, {uniforms: {strength: 'f32'}, textures: {picture: Light}, fragment: SHADE});
  const draw = () => {
    const frame = gpu.beginFrame();
    frame.runScreen(fill, {target: picture});
    frame.runScreen(show, {target: screen, uniforms: {strength: 1}, textures: {picture}});
    frame.beginPass({target: screen, camera, light}).end();
    frame.beginPass({target: picture, camera, light}).end();
    frame.submit();
  };
  draw();
  expect(getPasses()).toEqual(['clear resolve', 'clear resolve', 'load resolve', 'load resolve']);
  draw();
  screen.samples = 1;
  draw();
  const pipelines = callsOf('createRenderPipeline').map(([{fragment, multisample}]) => [fragment.targets[0].format, multisample.count]);
  expect(pipelines).toEqual([['rgba16float', 4], ['bgra8unorm-srgb', 4], ['bgra8unorm-srgb', 1]]);
});

test('mistakes in running a screen shader throw', async () => {
  const {gpu, camera, light, screen, picture} = setup();
  const Other = {color: 'rgba8unorm'} as const;
  const other = gpu.createFramebuffer({size: screen, textures: Other});
  const show = await ScreenShader.create(gpu, {textures: {picture: Light}, fragment: SHADE});
  const copy = await ScreenShader.create(gpu, {textures: {picture: Light}, target: Light, fragment: WRITE});
  const textures = {picture};
  const frame = gpu.beginFrame();
  expect(() => frame.runScreen(show, {target: screen, textures})).toThrow('nothing was drawn to textures.picture');
  frame.beginPass({target: picture, camera, light}).end();
  expect(() => frame.runScreen(copy, {target: picture, textures})).toThrow('can not be read at the same time');
  // @ts-expect-error
  expect(() => frame.runScreen(show, {target: screen})).toThrow('textures.picture is missing');
  // @ts-expect-error
  expect(() => frame.runScreen(show, {target: picture, textures})).toThrow('Create the shader with `target`');
  // @ts-expect-error
  expect(() => frame.runScreen(copy, {target: screen, textures})).toThrow('Create the shader without `target`');
  // @ts-expect-error
  expect(() => frame.runScreen(copy, {target: other, textures})).toThrow('the framebuffer has {color: rgba8unorm}, but the target of the shader is {color: rgba16float}');

  const pass = frame.beginPass({target: screen, camera, light});
  expect(() => frame.runScreen(show, {target: screen, textures})).toThrow('the previous pass has not ended');
  pass.end();
  const foreign = createFakeGpu();
  const foreignFrame = foreign.gpu.beginFrame();
  const foreignScreen = foreign.gpu.createCanvasTarget(foreign.canvas);
  expect(() => foreignFrame.runScreen(show, {target: foreignScreen, textures})).toThrow('the shader was created by another Gpu');
  frame.submit();
  expect(() => frame.runScreen(show, {target: screen, textures})).toThrow('already been submitted');
});

test('a model can not read the framebuffer that its pass draws to', async () => {
  const {gpu, camera, light, picture, box} = setup();
  const reader = await ShaderRenderer.create(gpu, {textures: {picture: Light}});
  const pass = gpu.beginFrame().beginPass({target: picture, camera, light});
  expect(() => reader.draw(pass, [box], {textures: {picture}})).toThrow('can not be read at the same time');
});

test('mistakes in creating a screen shader throw', async () => {
  const {gpu} = setup();
  const create = (options: object) => ScreenShader.create(gpu, {fragment: SHADE, ...options});
  await expect(create({fragment: WRITE})).rejects.toThrow('fn shade(pixel: gs_Pixel) -> gs_Output');
  await expect(create({target: Light})).rejects.toThrow('fn write(pixel: gs_Pixel) -> gs_Texels');
  await expect(create({target: {}, fragment: WRITE})).rejects.toThrow('there are 0 textures');
  await expect(create({buffers: {items: {fields: {x: 'f32'}, access: 'write'}}})).rejects.toThrow('can only read buffers');
  await expect(create({fragment: `${SHADE}\nfn make() { var pixel: gs_Pixel; }`})).rejects.toThrow('do not create the structs');

  const Mixed = {color: 'rgba16float', depth: 'r32float'} as const;
  const fragment = 'fn shade(pixel: gs_Pixel) -> gs_Output { return gs_createColor(gs_sample_scene(pixel.uv).color.rgb); }';
  await expect(create({textures: {scene: Mixed}, fragment})).rejects.toThrow('Use gs_read_scene()');
  await expect(ShaderRenderer.create(gpu, {
    textures: {scene: Mixed},
    fragment: 'fn shade(surface: gs_Surface) -> gs_Output { let x = gs_sample_scene(surface.uv); return gs_createOutput(surface); }',
  })).rejects.toThrow('Use gs_read_scene()');
  await create({textures: {scene: Light}, fragment});
});

test('nothing is drawn by a screen shader after the device is lost', async () => {
  const {gpu, camera, light, screen, picture, loseDevice, callsOf} = setup();
  const show = await ScreenShader.create(gpu, {textures: {picture: Light}, fragment: SHADE});
  await loseDevice('unknown');
  const frame = gpu.beginFrame();
  frame.beginPass({target: picture, camera, light, clear: WHITE}).end();
  frame.beginFramebufferPass({target: picture, camera, clear: {color: new Vector4(0, 0, 0, 1)}}).end();
  frame.runScreen(show, {target: screen, textures: {picture}});
  frame.submit();
  expect(callsOf('beginRenderPass')).toHaveLength(0);
});
