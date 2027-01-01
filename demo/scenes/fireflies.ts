import {Vector3} from 'mathue';
import {
  BoxFactory, Color, ComputeShader, DirectionalLight, ShaderRenderer,
  type Frame, type Gpu, type PassOptions, type PerspectiveCamera, type Pass, type ShadowMap,
} from '../../src/index.ts';
import type {Demo, DemoContext, Scene} from '../Demo.ts';
import {createCamera, loadFox} from './common.ts';
import {createBlades, createField, createGrass} from './grass.ts';
import {loadMesh} from './mesh.ts';
import {loadPanel} from './panel.ts';

const MAX_COUNT = 20000;
const CENTER = Vector3.zero();
/** Fireflies stay in a box from -AREA to AREA, whose height is HEIGHT */
const AREA = 350;
const HEIGHT = 130;

/** Used by the buffer and both shaders, so that they always agree */
const Firefly = {position: 'vec3f', phase: 'f32', velocity: 'vec3f'} as const;

const createFireflies = (gpu: Gpu) => gpu.createStorageBuffer({
  fields: Firefly,
  count: MAX_COUNT,
  init: () => ({
    position: new Vector3((Math.random() * 2 - 1) * AREA, Math.random() * HEIGHT, (Math.random() * 2 - 1) * AREA),
    phase: Math.random() * Math.PI * 2,
    velocity: Vector3.zero(),
  }),
});

const createMove = (gpu: Gpu) => ComputeShader.create(gpu, {
  uniforms: {time: 'f32', deltaTime: 'f32', speed: 'f32'},
  buffers: {fireflies: {fields: Firefly, access: 'write'}},
  code: `
    const AREA = vec3f(${AREA}.0, ${HEIGHT / 2}.0, ${AREA}.0);
    const MIDDLE = vec3f(0.0, ${HEIGHT / 2 + 5}.0, 0.0);

    fn compute(index: u32) {
      var firefly = fireflies[index];
      let phase = firefly.phase;
      let time = gs_uniforms.time;
      // everyone wanders in its own way
      let wander = vec3f(
        sin(time * 0.7 + phase * 5.0 + firefly.position.z * 0.02),
        sin(time * 0.9 + phase * 9.0) * 0.5,
        cos(time * 0.6 + phase * 7.0 + firefly.position.x * 0.02),
      );
      // and is pushed back when it leaves the area
      let outside = max(abs(firefly.position - MIDDLE) - AREA, vec3f(0.0)) * sign(firefly.position - MIDDLE);
      let goal = wander * 25.0 - outside;
      firefly.velocity += (goal - firefly.velocity) * min(gs_uniforms.deltaTime * 2.0, 1.0);
      firefly.position += firefly.velocity * gs_uniforms.deltaTime * gs_uniforms.speed;
      fireflies[index] = firefly;
    }`,
});

const createGlow = (gpu: Gpu) => ShaderRenderer.create(gpu, {
  uniforms: {time: 'f32', size: 'f32', brightness: 'f32', glowColor: 'color'},
  buffers: {fireflies: {fields: Firefly, access: 'read'}},
  alphaMode: 'add',
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      let center = fireflies[vertex.copyIndex].position;
      // turns the square toward the camera
      let view = gs_getViewDirection(center);
      let right = normalize(cross(vec3f(0.0, 1.0, 0.0), view));
      let corner = right * vertex.modelPosition.x + cross(view, right) * vertex.modelPosition.y;
      moved.position = center + corner * gs_uniforms.size;
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      let phase = fireflies[surface.copyIndex].phase;
      let blink = pow(sin(gs_uniforms.time * 1.5 + phase) * 0.5 + 0.5, 2.0);
      let fade = max(1.0 - length(surface.uv * 2.0 - 1.0), 0.0);
      var output = gs_createOutput(surface);
      // a small white core in a wide glow
      let core = vec3f(smoothstep(0.75, 0.9, fade));
      output.color = vec4f((gs_uniforms.glowColor.rgb * fade * fade + core) * gs_uniforms.brightness, blink);
      return output;
    }`,
});

const loadThings = async () => {
  const [bladesPack, foxPack, particlePack] = await Promise.all([
    loadMesh({positions: createBlades(), color: [1, 1, 1, 1]}), loadFox(), loadPanel({color: [1, 1, 1, 1]}),
  ]);
  if (!bladesPack || !foxPack || !particlePack) {
    return null;
  }
  const groundPack = BoxFactory.create({size: new Vector3(900, 10, 900), color: Color.fromHex('#3f6212')});
  const ground = groundPack.instantiate();
  ground.transform.position.set(0, -5, -200);
  const fox = foxPack.instantiate();
  fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.9);
  return {
    packs: [bladesPack, foxPack, particlePack, groundPack],
    ground, fox, field: createField(bladesPack), particle: particlePack.instantiate(),
  };
};

type World = NonNullable<Awaited<ReturnType<typeof loadThings>>> & {
  readonly grass: Awaited<ReturnType<typeof createGrass>>;
  readonly camera: PerspectiveCamera;
};

const MOON = {
  light: new DirectionalLight({direction: new Vector3(1, -1.2, -0.4), color: Color.fromHex('#a5b4fc'), intensity: 0.12}),
  ambient: Color.linear(0.015, 0.02, 0.04),
  clear: Color.fromHex('#0b1026'),
};
const [rootColor, tipColor, glowColor] = ['#3f6212', '#a3e635', '#d9f99d'].map(Color.fromHex);

/** The fox and the grass in the moonlight */
const drawWorld = (frame: Frame, time: number, {standard}: DemoContext, target: PassOptions['target'], world: World, shadow: ShadowMap): Pass => {
  const {fox, ground, field, grass} = world;
  fox.applyAnimation('Survey', time % fox.pack.getAnimationDuration('Survey'));
  const uniforms = {time, wind: 0.5, rootColor, tipColor};

  const shadowPass = frame.beginShadowPass({target: shadow, light: MOON.light, center: CENTER, radius: 300});
  standard.draw(shadowPass, [fox]);
  grass.draw(shadowPass, field, {uniforms});
  shadowPass.end();

  const pass = frame.beginPass({target, camera: world.camera, shadow, ...MOON});
  standard.draw(pass, [fox, ground]);
  grass.draw(pass, field, {uniforms});
  return pass;
};

type Night = Pick<Scene, 'packs'> & {
  readonly dispose: () => void;
  /** More than 1 is brighter than the screen can show */
  readonly draw: (frame: Frame, time: number, target: PassOptions['target'], brightness: number) => void;
};

/** Fireflies over the grass, which can be drawn to a screen or a framebuffer. Returns `null` if something could not be loaded. */
const createNight = async (context: DemoContext, initialCount: number): Promise<Night | null> => {
  const {gpu, controls} = context;
  const things = await loadThings();
  if (!things) {
    return null;
  }
  const [grass, move, glow] = await Promise.all([createGrass(gpu), createMove(gpu), createGlow(gpu)]);
  const world = {...things, grass, camera: createCamera(new Vector3(0, 110, 260), new Vector3(0, 30, 0))};
  const getCount = controls.addSlider({label: '数', min: 0, max: MAX_COUNT, step: 100, value: initialCount});
  const getSpeed = controls.addSlider({label: '速さ', min: 0, max: 4, step: 0.1, value: 1});
  const getSize = controls.addSlider({label: '大きさ', min: 1, max: 12, step: 0.5, value: 4});
  let resources: {shadow: ShadowMap; fireflies: ReturnType<typeof createFireflies>} | undefined;
  let lastTime = 0;

  return {
    packs: things.packs,
    dispose: () => [grass, glow, resources?.shadow, resources?.fireflies].forEach((resource) => resource?.dispose()),
    draw: (frame, time, target, brightness) => {
      resources ??= {shadow: gpu.createShadowMap({size: 4096}), fireflies: createFireflies(gpu)};
      const buffers = {fireflies: resources.fireflies};
      const count = getCount();
      // a hidden tab stops, and its fireflies must not jump when it returns
      const deltaTime = Math.min(time - lastTime, 0.05);
      lastTime = time;
      frame.compute(move, {count, uniforms: {time, deltaTime, speed: getSpeed()}, buffers});

      const pass = drawWorld(frame, time, context, target, world, resources.shadow);
      // after everything else, because light is added to what is already there
      glow.drawCopies(pass, things.particle, {count, uniforms: {time, size: getSize(), brightness, glowColor}, buffers});
      pass.end();
    },
  };
};

const firefliesDemo: Demo = {
  id: 'fireflies',
  title: 'ホタル',
  description: '位置はストレージバッファーにあり、コンピュートシェーダーが毎フレーム動かします。CPU は位置を知りません。',
  create: async (context) => {
    const night = await createNight(context, 1500);
    return night && {...night, draw: (frame, time) => night.draw(frame, time, context.screen, 1)};
  },
};

export {createNight, firefliesDemo};
