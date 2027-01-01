import {Vector3} from 'mathue';
import {BoxFactory, Color, ShaderRenderer, type Framebuffer, type Gpu, type ModelInstance} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, UP, createCamera, createSun, loadFox} from './common.ts';

const ORBIT = 110;
const PILLAR_PRIORITY = 100;
const FOX_PRIORITY = 200;

/** What the nearest thing of each pixel writes, used by the framebuffer and both shaders */
const Scene = {depth: 'r32float', priority: 'r8unorm'} as const;

/** Writes what can hide others */
const createRecord = (gpu: Gpu) => ShaderRenderer.create(gpu, {
  uniforms: {priority: 'f32'},
  target: Scene,
  fragment: `
    fn write(surface: gs_Surface) -> gs_Texels {
      var texels: gs_Texels;
      texels.depth = surface.depth;
      texels.priority = gs_uniforms.priority / 255.0;
      return texels;
    }`,
});

/** Draws over everything, and decides by itself where it is hidden */
const createGhost = (gpu: Gpu) => ShaderRenderer.create(gpu, {
  uniforms: {priority: 'f32', amount: 'f32'},
  textures: {scene: Scene},
  fragment: `
    // 16 thresholds from 0 to 1, spread evenly in every 4x4 pixels
    const BAYER = array(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

    fn isVisible(surface: gs_Surface) -> bool {
      let front = gs_read_scene(surface.screenUv);
      if (front.depth >= surface.depth) {
        return true;
      }
      // rounded, because 8 bits do not keep exactly the number that was written
      if (gs_uniforms.priority <= round(front.priority * 255.0)) {
        return false;
      }
      let place = surface.pixel % 4u;
      let thresholds = BAYER;
      return (thresholds[place.y * 4u + place.x] + 0.5) / 16.0 < gs_uniforms.amount;
    }

    fn shade(surface: gs_Surface) -> gs_Output {
      if (!isVisible(surface)) {
        discard;
      }
      return gs_createOutput(surface);
    }`,
});

const loadThings = async () => {
  const foxPack = await loadFox();
  if (!foxPack) {
    return null;
  }
  const createBox = (size: Vector3, color: string, y: number): ModelInstance => {
    const box = BoxFactory.create({size, color: Color.fromHex(color)}).instantiate();
    box.transform.position.set(0, y, 0);
    return box;
  };
  const ground = createBox(new Vector3(500, 10, 500), '#cbd5e1', -5);
  const pillar = createBox(new Vector3(70, 130, 70), '#14b8a6', 65);
  const box = createBox(new Vector3(45, 45, 45), '#6366f1', 22.5);
  const fox = foxPack.instantiate();
  return {packs: [foxPack, ground.pack, pillar.pack, box.pack], ground, pillar, box, fox};
};

/** Places something on the circle around the pillar */
const moveAround = ({transform}: ModelInstance, angle: number): void => {
  transform.position.set(Math.sin(angle) * ORBIT, transform.position.y, Math.cos(angle) * ORBIT);
  transform.rotation.setAxisAndAngle(UP, angle + Math.PI / 2);
};

const seeThroughDemo: Demo = {
  id: 'see-through',
  title: '優先度で透ける',
  description: 'キツネ(200)は柱(100)より優先度が高く、奥でも網目状に見えます。箱は低いので、隠れるだけです。',
  create: async ({gpu, screen, standard, controls}) => {
    const things = await loadThings();
    if (!things) {
      return null;
    }
    const {packs, ground, pillar, box, fox} = things;
    const [record, ghost] = await Promise.all([createRecord(gpu), createGhost(gpu)]);
    const common = {target: screen, camera: createCamera(new Vector3(0, 130, 380), new Vector3(-20, 30, 0)), light: createSun(), ambient: AMBIENT};
    const duration = fox.pack.getAnimationDuration('Run');
    const getAmount = controls.addSlider({label: '見える割合', min: 0, max: 1, step: 0.05, value: 0.5});
    const getBoxPriority = controls.addSlider({label: '箱の優先度', min: 0, max: 255, step: 1, value: 50});
    let scene: Framebuffer<typeof Scene> | undefined;

    return {
      packs,
      dispose: () => [record, ghost, scene].forEach((resource) => resource?.dispose()),
      draw: (frame, time) => {
        scene ??= gpu.createFramebuffer({size: screen, textures: Scene});
        moveAround(fox, time * 0.9);
        moveAround(box, time * 0.9 + Math.PI);
        fox.applyAnimation('Run', time % duration);

        const scenePass = frame.beginFramebufferPass({target: scene, camera: common.camera, clear: {depth: 1, priority: 0}});
        record.draw(scenePass, [pillar, ground], {uniforms: {priority: PILLAR_PRIORITY}});
        scenePass.end();

        const pass = frame.beginPass({...common, clear: BACKGROUND});
        standard.draw(pass, [pillar, ground]);
        pass.end();

        // the depth starts again in each pass, so only the shader decides what the pillar hides
        const ghostPass = frame.beginPass(common);
        const amount = getAmount();
        ghost.draw(ghostPass, [fox], {uniforms: {priority: FOX_PRIORITY, amount}, textures: {scene}});
        ghost.draw(ghostPass, [box], {uniforms: {priority: getBoxPriority(), amount}, textures: {scene}});
        ghostPass.end();
      },
    };
  },
};

export {seeThroughDemo};
