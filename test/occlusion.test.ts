import {expect, test} from 'bun:test';
import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, PerspectiveCamera, StandardRenderer} from '../src/index.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');

const setup = () => {
  const fake = createFakeGpu();
  const {gpu, canvas} = fake;
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
  const target = gpu.createCanvasTarget(canvas);
  const occlusion = gpu.createAmbientOcclusion(target);
  const standard = new StandardRenderer(gpu);
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  return {...fake, camera, occlusion, standard, box, passOptions: {target, camera, light, occlusion}};
};

test('the occlusion is calculated after its depth was drawn', () => {
  const {gpu, camera, occlusion, standard, box, passOptions, callsOf} = setup();
  const frame = gpu.beginFrame();
  const depthPass = frame.beginDepthPass({target: occlusion, camera, radius: 1});
  standard.draw(depthPass, [box]);
  expect(callsOf('beginRenderPass')).toHaveLength(1);
  depthPass.end();
  expect(callsOf('beginRenderPass')).toHaveLength(3);
  const pass = frame.beginPass(passOptions);
  standard.draw(pass, [box]);
  pass.end();
  frame.submit();

  const compares = callsOf('createRenderPipeline').flatMap(([{depthStencil}]) => depthStencil ? [depthStencil.depthCompare] : []);
  expect(compares).toEqual(['greater', 'less']);
});

test('mistakes in the occlusion throw', () => {
  const {gpu, camera, occlusion, passOptions, canvas} = setup();
  const attempt = (action: (frame: ReturnType<typeof gpu.beginFrame>) => unknown, message: string) => {
    expect(() => action(gpu.beginFrame())).toThrow(message);
    // discards the frame
    expect(() => gpu.beginFrame()).toThrow('was not submitted');
  };
  attempt((frame) => frame.beginPass(passOptions), 'nothing was drawn for the occlusion');
  attempt((frame) => frame.beginDepthPass({target: occlusion, camera, radius: 0}), 'radius is 0');
  attempt((frame) => frame.beginDepthPass({target: occlusion, camera, radius: 1, strength: -1}), 'strength is -1');

  const drawDepth = () => {
    const frame = gpu.beginFrame();
    frame.beginDepthPass({target: occlusion, camera, radius: 1}).end();
    frame.submit();
  };
  drawDepth();
  attempt((frame) => frame.beginPass({...passOptions, viewport: {x: 0, y: 0, width: 0.5, height: 1}}), 'can not be used with a viewport');
  const other = gpu.createCanvasTarget(createFakeGpu().canvas);
  attempt((frame) => frame.beginPass({...passOptions, target: other}), 'created for another canvas target');
  camera.position.x += 1;
  attempt((frame) => frame.beginPass(passOptions), 'the camera or the size of the canvas has changed');
  drawDepth();
  // the same shape, so only the size tells
  Object.assign(canvas, {clientWidth: canvas.clientWidth / 2, clientHeight: canvas.clientHeight / 2});
  attempt((frame) => frame.beginPass(passOptions), 'the camera or the size of the canvas has changed');

  occlusion.dispose();
  attempt((frame) => frame.beginPass(passOptions), 'has already been disposed');
  expect(() => createFakeGpu().gpu.createAmbientOcclusion(other)).toThrow('created by another Gpu');
});

test('the occlusion does nothing after the device was lost', async () => {
  const {gpu, camera, occlusion, passOptions, loseDevice, callsOf} = setup();
  await loseDevice('unknown');
  const frame = gpu.beginFrame();
  frame.beginDepthPass({target: occlusion, camera, radius: 1}).end();
  frame.beginPass(passOptions).end();
  frame.submit();
  expect(callsOf('beginRenderPass')).toHaveLength(0);
});
