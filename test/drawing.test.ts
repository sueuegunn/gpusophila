import {expect, spyOn, test} from 'bun:test';
import {Matrix4, Vector3, Vector4} from 'mathue';
import {BoxFactory, Color, DirectionalLight, Gpu, PerspectiveCamera, StandardRenderer, Transform} from '../src/index.ts';
import {AssetPack, type AssetPrimitive} from '../src/asset/AssetPack.ts';
import {InstanceStruct} from '../src/gpu/InstanceStruct.ts';
import {createFakeGpu} from './fakeGpu.ts';

const WHITE = Color.fromHex('#fff');
const INSTANCE_FLOATS = InstanceStruct.byteSize / 4;

const setup = (options = {}) => {
  const fake = createFakeGpu(options);
  const {gpu, canvas} = fake;
  const target = gpu.createCanvasTarget(canvas);
  const standard = new StandardRenderer(gpu);
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE});
  const pack = createPack();
  return {...fake, target, standard, pack, passOptions: {target, camera, light, clear: WHITE}};
};

const createPack = () => BoxFactory.create({size: Vector3.one(), color: WHITE});

/** x of the position of every instance that was sent to the GPU */
const sentPositions = (fake: ReturnType<typeof setup>): number[] => {
  return fake.callsOf('writeBuffer')
    .filter(([buffer]) => buffer.descriptor.label === 'gpusophila instances')
    .flatMap(([, , data]) => Array.from({length: data.length / INSTANCE_FLOATS}, (_, i) => data[i * INSTANCE_FLOATS + 12]));
};

test('each draw keeps the values at the time of its call', () => {
  const fake = setup();
  const box = fake.pack.instantiate();
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [box]);
  box.transform.position.set(5, 0, 0);
  fake.standard.draw(pass, [box]);
  pass.end();
  frame.submit();

  expect(sentPositions(fake)).toEqual([0, 5]);
  // [indexCount, instanceCount, firstIndex, baseVertex, firstInstance]
  expect(fake.callsOf('drawIndexed')).toEqual([[36, 1, 0, 0, 0], [36, 1, 0, 0, 1]]);
});

test('instances of a pack share a draw call and the GPU buffers, across renderers and frames', () => {
  const fake = setup();
  const boxes = [1, 2, 3].map(() => fake.pack.instantiate());
  for (const renderer of [fake.standard, new StandardRenderer(fake.gpu)]) {
    const frame = fake.gpu.beginFrame();
    const pass = frame.beginPass(fake.passOptions);
    renderer.draw(pass, boxes);
    pass.end();
    frame.submit();
  }
  expect(fake.callsOf('drawIndexed')).toEqual([[36, 3, 0, 0, 0], [36, 3, 0, 0, 0]]);
  expect(fake.callsOf('createBuffer').filter(([{label}]) => label === 'gpusophila asset')).toHaveLength(4);
});

test('a draw is split where the winding changes and where a buffer is full', () => {
  const fake = setup();
  const boxes = Array.from({length: 1030}, () => fake.pack.instantiate());
  boxes[2].transform.scale.set(-1, 1, 1);
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, boxes);
  pass.end();
  frame.submit();

  expect(fake.callsOf('drawIndexed').map(([, count, , , first]) => [first, count])).toEqual([[0, 2], [2, 1], [3, 1021], [0, 6]]);
  const frontFaces = fake.callsOf('createRenderPipeline').map(([{primitive}]) => primitive.frontFace);
  expect(frontFaces).toEqual(['ccw', 'cw']);
  expect(sentPositions(fake)).toHaveLength(1030);
});

test('child nodes follow their parents and the instance', () => {
  const fake = setup();
  const {mesh} = fake.pack.roots[0];
  const at = (x: number) => new Transform(new Vector3(x, 0, 0));
  const child = {transform: at(1), mesh, children: []};
  const pack = new AssetPack([{transform: at(10), children: [child]}]);
  const instance = pack.instantiate();
  instance.transform.position.set(100, 0, 0);

  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [instance]);
  pass.end();
  frame.submit();
  expect(sentPositions(fake)).toEqual([111]);
});

test('materials that blend are drawn last, in the order of the instances', () => {
  const fake = setup();
  const [{mesh}] = fake.pack.roots;
  const solid = mesh!.primitives[0];
  const withAlpha = (alphaMode: 'mask' | 'blend') => ({...solid, material: {...solid.material, alphaMode}});
  const createInstance = (x: number, primitives: AssetPrimitive[]) => {
    const instance = new AssetPack([{transform: new Transform(), mesh: {primitives}, children: []}]).instantiate();
    instance.transform.position.set(x, 0, 0);
    return instance;
  };
  const glass = createInstance(1, [withAlpha('blend'), solid]);
  const box = createInstance(2, [withAlpha('mask')]);

  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [glass, box]);
  pass.end();
  frame.submit();
  expect(sentPositions(fake)).toEqual([1, 2, 1]);
  const pipelines = fake.callsOf('setPipeline').map(([{descriptor}]) => [descriptor.label, descriptor.depthStencil.depthWriteEnabled]);
  expect(pipelines).toEqual([
    ['gpusophila standard opaque', true], ['gpusophila standard mask', true], ['gpusophila standard blend', false],
  ]);
});

test('an image is uploaded once with its mipmaps, and destroyed by release()', () => {
  const fake = setup();
  const solid = fake.pack.roots[0].mesh!.primitives[0];
  const image = {source: {width: 8, height: 4} as ImageBitmap};
  const sampler = {wrapU: 'repeat', wrapV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'none'} as const;
  const withTexture = () => ({...solid, material: {...solid.material, baseColorTexture: {image, sampler}}});
  const pack = new AssetPack([{transform: new Transform(), mesh: {primitives: [withTexture(), withTexture()]}, children: []}]);

  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [pack.instantiate()]);
  pass.end();
  frame.submit();
  expect(fake.callsOf('copyExternalImageToTexture')).toHaveLength(1);
  const [[descriptor]] = fake.callsOf('createTexture').filter(([{label}]) => label === 'gpusophila asset');
  expect(descriptor.mipLevelCount).toBe(4);
  fake.gpu.release(pack);
  expect(fake.callsOf('texture.destroy')).toHaveLength(1);
});

/** A box that follows `jointCount` joints, the first of which is at x = 1 */
const createSkinnedPack = (pack: AssetPack, jointCount: number): AssetPack => {
  const [solid] = pack.primitives;
  const buffer = {data: new Uint8Array(24 * 16)};
  const primitive = {...solid, skinning: {joints: buffer, weights: buffer, jointCount}};
  const joints = Array.from({length: jointCount}, () => ({transform: new Transform(new Vector3(1, 0, 0)), children: []}));
  const skin = {joints, inverseBindMatrices: joints.map(() => Matrix4.identity())};
  return new AssetPack([{transform: new Transform(), mesh: {primitives: [primitive, primitive]}, skin, children: []}, ...joints]);
};

test('the primitives of an instance share its bones, and a draw is split where their buffer is full', () => {
  const fake = setup();
  const pack = createSkinnedPack(fake.pack, 3000);
  const instances = [1, 2, 3].map(() => pack.instantiate());
  instances.forEach((instance, i) => {
    // before the first draw
    instance.skins[0].joints[0].transform.position.x = i + 1;
  });
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, instances);
  pass.end();
  frame.submit();

  // a buffer has room for the bones of 2 instances
  expect(fake.callsOf('drawIndexed').map(([, count, , , first]) => [first, count])).toEqual([[0, 2], [2, 1], [3, 2], [5, 1]]);
  const sent = fake.callsOf('writeBuffer').filter(([buffer]) => buffer.descriptor.label === 'gpusophila bones');
  expect(sent.map(([, , data]) => data.length / 16)).toEqual([6000, 3000]);
  expect([sent[0][2][12], sent[0][2][3000 * 16 + 12], sent[1][2][12]]).toEqual([1, 2, 3]);
  expect(fake.callsOf('createRenderPipeline').map(([{vertex}]) => [vertex.entryPoint, vertex.buffers.length])).toEqual([['gs_internal_skinnedVertexMain', 5]]);
});

test('a skin with more joints than a buffer usually has is drawn', () => {
  const fake = setup();
  const instance = createSkinnedPack(fake.pack, 10000).instantiate();
  for (let i = 0; i < 2; i++) {
    const frame = fake.gpu.beginFrame();
    const pass = frame.beginPass(fake.passOptions);
    fake.standard.draw(pass, [instance]);
    pass.end();
    frame.submit();
  }
  const created = fake.callsOf('createBuffer').filter(([{label}]) => label === 'gpusophila bones');
  expect(created.map(([{size}]) => size)).toEqual([10000 * 64]);
});

const SHADOW_AREA = {center: Vector3.zero(), radius: 10};

test('a shadow pass draws what casts shadows, and its picture can be used again in later frames', () => {
  const fake = setup();
  const shadow = fake.gpu.createShadowMap({size: 512});
  const {light} = fake.passOptions;
  const solid = [...fake.pack.primitives][0];
  const glass = {...solid, material: {...solid.material, alphaMode: 'blend'}} as const;
  const instance = new AssetPack([{transform: new Transform(), mesh: {primitives: [solid, glass]}, children: []}]).instantiate();

  const first = fake.gpu.beginFrame();
  const shadowPass = first.beginShadowPass({target: shadow, light, ...SHADOW_AREA});
  expect(shadowPass.isShadow).toBe(true);
  fake.standard.draw(shadowPass, [instance]);
  shadowPass.end();
  first.submit();
  expect(fake.callsOf('drawIndexed')).toHaveLength(1);
  const [[pipeline]] = fake.callsOf('createRenderPipeline');
  expect([pipeline.fragment, pipeline.depthStencil.format, pipeline.multisample.count]).toEqual([undefined, 'depth32float', 1]);

  const second = fake.gpu.beginFrame();
  const pass = second.beginPass({...fake.passOptions, shadow});
  fake.standard.draw(pass, [instance]);
  pass.end();
  second.submit();
  expect(fake.callsOf('drawIndexed')).toHaveLength(3);
  const views = fake.callsOf('createBindGroup').filter(([{label}]) => label === 'gpusophila pass').map(([{entries}]) => entries[1].resource);
  expect(views).toHaveLength(2);
  expect(views[0]).not.toBe(shadow.textureView);
  expect(views[1]).toBe(shadow.textureView);
});

test('a shadow map covers the radius around the center, and moves by whole pixels', () => {
  const fake = setup();
  const shadow = fake.gpu.createShadowMap({size: 100});
  const light = new DirectionalLight({direction: new Vector3(1, -2, 0.5), color: WHITE});
  const project = (center: Vector3, point: Vector3): number[] => {
    shadow.look({target: shadow, light, center, radius: 10});
    return [...new Vector4(point.x, point.y, point.z, 1).applyMatrix4(shadow.viewProjection).elements];
  };
  const center = new Vector3(30, -7, 12);
  const [x, y, z, w] = project(center, center);
  // half a pixel is 0.01 of the clip space
  expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(0.0101);
  expect([z, w]).toEqual([expect.closeTo(0.5), 1]);
  // toward the sun is nearer
  expect(project(center, new Vector3(29, -5, 11.5))[2]).toBeLessThan(0.5);

  const steps = Array.from({length: 20}, (_, i) => project(new Vector3(i * 0.037, 0, 0), Vector3.zero())[0] * 50);
  const moved = steps.map((step) => step - steps[0]);
  expect(Math.max(...moved.map((pixels) => Math.abs(pixels - Math.round(pixels))))).toBeLessThan(0.001);
  expect(Math.max(...moved.map(Math.abs))).toBeGreaterThan(1);
});

test('mistakes with a shadow map throw', () => {
  const fake = setup();
  const {gpu, passOptions} = fake;
  const {light} = passOptions;
  const shadow = gpu.createShadowMap();
  expect(() => gpu.createShadowMap({size: 0.5})).toThrow('size');

  const frame = gpu.beginFrame();
  expect(() => frame.beginPass({...passOptions, shadow})).toThrow('beginShadowPass()');
  expect(() => frame.beginShadowPass({target: shadow, light, center: Vector3.zero(), radius: 0})).toThrow('radius');
  expect(() => frame.beginPass({...passOptions, shadow})).toThrow('beginShadowPass()');
  frame.beginShadowPass({target: shadow, light, ...SHADOW_AREA}).end();
  const wrong = {...passOptions, shadow, shadowSamples: 4 as 9};
  expect(() => frame.beginPass(wrong)).toThrow('1, 9 or 25');
  light.direction.set(1, -1, 0);
  expect(() => frame.beginPass({...passOptions, shadow})).toThrow('direction');
  expect(() => shadow.dispose()).toThrow('frame.submit()');
  frame.submit();
  shadow.dispose();
  const next = gpu.beginFrame();
  expect(() => next.beginShadowPass({target: shadow, light, ...SHADOW_AREA})).toThrow('disposed');
});

test('settings of a canvas change from the next frame, and not between its passes', () => {
  const fake = setup();
  const {gpu, target, passOptions} = fake;
  const drawFrame = (change = () => {}): number[] => {
    const before = fake.callsOf('createRenderPipeline').length;
    const frame = gpu.beginFrame();
    const samples = [0, 1].map((index) => {
      const pass = frame.beginPass(passOptions);
      fake.standard.draw(pass, [fake.pack.instantiate()]);
      pass.end();
      if (index === 0) {
        change();
      }
      return pass.format.samples;
    });
    frame.submit();
    return [...samples, fake.callsOf('createRenderPipeline').length - before];
  };
  const change = () => {
    target.samples = 1;
    target.maxPixelRatio = 0.5;
  };
  expect(drawFrame(change)).toEqual([4, 4, 1]);
  expect(target.canvas.width).toBe(400);
  expect(drawFrame()).toEqual([1, 1, 1]);
  expect(target.canvas.width).toBe(200);
  const resolves = fake.callsOf('beginRenderPass').map(([{colorAttachments: [{resolveTarget}]}]) => resolveTarget !== undefined);
  expect(resolves).toEqual([true, true, false, false]);
  // the depth and MSAA of the first size
  expect(fake.callsOf('texture.destroy')).toHaveLength(2);

  target.samples = 4;
  // the pipeline of 4 samples is still there
  expect(drawFrame()).toEqual([4, 4, 0]);
  expect(() => Object.assign(target, {samples: 2})).toThrow('only 1 and 4');
  expect(() => Object.assign(target, {maxPixelRatio: 0})).toThrow('more than 0');
});

test('anisotropy applies to smooth textures only, and can change', () => {
  const fake = setup();
  const [solid] = fake.pack.primitives;
  const image = {source: {width: 8, height: 8} as ImageBitmap};
  const primitives = (['linear', 'nearest'] as const).map((magFilter) => {
    const sampler = {wrapU: 'repeat', wrapV: 'repeat', magFilter, minFilter: 'linear', mipmapFilter: 'linear'} as const;
    return {...solid, material: {...solid.material, baseColorTexture: {image, sampler}}};
  });
  const instance = new AssetPack([{transform: new Transform(), mesh: {primitives}, children: []}]).instantiate();
  const draw = (): unknown[] => {
    const before = fake.callsOf('createSampler').length;
    const frame = fake.gpu.beginFrame();
    const pass = frame.beginPass(fake.passOptions);
    fake.standard.draw(pass, [instance]);
    pass.end();
    frame.submit();
    return fake.callsOf('createSampler').slice(before).filter(([{label}]) => label === 'gpusophila sampler').map(([{maxAnisotropy}]) => maxAnisotropy);
  };
  expect(draw()).toEqual([1, 1]);
  fake.gpu.maxAnisotropy = 8;
  expect(draw()).toEqual([8, 1]);
  fake.gpu.maxAnisotropy = 8;
  expect(draw()).toEqual([]);
  expect(fake.callsOf('copyExternalImageToTexture')).toHaveLength(1);
  for (const value of [0, 2.5, 17, NaN]) {
    expect(() => Object.assign(fake.gpu, {maxAnisotropy: value})).toThrow('from 1 to 16');
  }
});

test('the canvas follows its displayed size, and its textures are recreated only then', () => {
  const fake = setup();
  const canvasTextures = () => fake.callsOf('createTexture').filter(([{label}]) => label.includes('canvas'));
  const drawFrame = () => {
    const frame = fake.gpu.beginFrame();
    frame.beginPass(fake.passOptions).end();
    frame.submit();
  };
  drawFrame();
  drawFrame();
  expect([fake.canvas.width, fake.canvas.height]).toEqual([400, 200]);
  expect(canvasTextures()).toHaveLength(2);

  Object.assign(fake.canvas, {clientWidth: 500});
  drawFrame();
  expect(fake.canvas.width).toBe(500);
  expect(canvasTextures()).toHaveLength(4);
  expect(fake.callsOf('texture.destroy')).toHaveLength(2);
});

test('the clear of a partial viewport keeps the rest of the target', () => {
  const fake = setup();
  const frame = fake.gpu.beginFrame();
  frame.beginPass(fake.passOptions).end();
  frame.beginPass({...fake.passOptions, viewport: {x: 0.5, y: 0, width: 0.5, height: 0.5}}).end();
  frame.submit();

  const loadOps = fake.callsOf('beginRenderPass').map(([{colorAttachments}]) => colorAttachments[0].loadOp);
  expect(loadOps).toEqual(['clear', 'load']);
  expect(fake.callsOf('setViewport')[1]).toEqual([200, 0, 200, 100, 0, 1]);
  expect(fake.callsOf('draw')).toHaveLength(1);
});

test('release() waits for the frame in progress', () => {
  const fake = setup();
  const box = fake.pack.instantiate();
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [box]);
  fake.gpu.release(fake.pack);
  expect(fake.callsOf('buffer.destroy')).toHaveLength(0);
  expect(() => fake.standard.draw(pass, [box])).toThrow('released');
  pass.end();
  frame.submit();
  expect(fake.callsOf('buffer.destroy')).toHaveLength(4);
});

test('mistakes are reported at the line of the call', () => {
  const fake = setup();
  const other = setup();
  const {gpu, standard, passOptions} = fake;
  const frame = gpu.beginFrame();
  const pass = frame.beginPass(passOptions);
  expect(() => frame.beginPass(passOptions)).toThrow('previous pass has not ended');
  expect(() => frame.submit()).toThrow('last pass has not ended');
  expect(() => other.standard.draw(pass, [])).toThrow('another Gpu');
  expect(() => gpu.dispose()).toThrow('in progress');
  pass.end();
  expect(() => pass.end()).toThrow('already ended');
  expect(() => standard.draw(pass, [])).toThrow('already ended');
  expect(() => frame.beginPass({...passOptions, target: other.target})).toThrow('another Gpu');
  frame.submit();
  expect(() => frame.submit()).toThrow('already been submitted');
  expect(() => frame.beginPass(passOptions)).toThrow('already been submitted');
});

test('a frame that was not submitted is reported once, and the next one works', () => {
  const {gpu} = setup();
  gpu.beginFrame();
  expect(() => gpu.beginFrame()).toThrow('not submitted');
  gpu.beginFrame().submit();
});

test('dispose() frees everything, but not the device of the user', () => {
  const fake = setup();
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [fake.pack.instantiate()]);
  pass.end();
  frame.submit();
  fake.gpu.dispose();

  expect(fake.callsOf('buffer.destroy')).toHaveLength(fake.callsOf('createBuffer').length);
  expect(fake.callsOf('texture.destroy')).toHaveLength(fake.callsOf('createTexture').length);
  expect(fake.callsOf('device.destroy')).toHaveLength(0);
  expect(() => fake.gpu.beginFrame()).toThrow('disposed');
});

test('a lost device is reported once, and nothing is requested from it after that', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const reasons: string[] = [];
  const fake = setup({onLost: ({reason}: GPUDeviceLostInfo) => reasons.push(reason)});
  await fake.loseDevice('unknown');
  expect(reasons).toEqual(['unknown']);
  expect(warning).toHaveBeenCalledTimes(1);

  const before = fake.calls.length;
  const frame = fake.gpu.beginFrame();
  const pass = frame.beginPass(fake.passOptions);
  fake.standard.draw(pass, [fake.pack.instantiate()]);
  pass.end();
  frame.submit();
  expect(fake.calls.length).toBe(before);

  const destroyed = setup({onLost: () => reasons.push('must not be called')});
  await destroyed.loseDevice('destroyed');
  expect(reasons).toHaveLength(1);
  expect(warning).toHaveBeenCalledTimes(1);
  warning.mockRestore();
});

test('Gpu.request() returns null with a warning if there is no adapter', async () => {
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const original = navigator.gpu;
  Object.defineProperty(navigator, 'gpu', {value: {requestAdapter: async () => null}, configurable: true});
  expect(await Gpu.request()).toBeNull();
  Object.defineProperty(navigator, 'gpu', {value: undefined, configurable: true});
  expect(await Gpu.request()).toBeNull();
  expect(warning).toHaveBeenCalledTimes(2);
  Object.defineProperty(navigator, 'gpu', {value: original, configurable: true});
  warning.mockRestore();
});

test('a transform that is not a number is reported, instead of drawing nothing', () => {
  const fake = setup();
  const box = fake.pack.instantiate();
  box.transform.position.set(NaN, 0, 0);
  const pass = fake.gpu.beginFrame().beginPass(fake.passOptions);
  expect(() => fake.standard.draw(pass, [box])).toThrow('not a number');
});
