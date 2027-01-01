import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, type AmbientOcclusion, type Gpu, type ModelInstance, type ShadowMap} from '../../src/index.ts';
import type {Demo, DemoContext} from '../Demo.ts';
import {BACKGROUND, createCamera, loadFox} from './common.ts';

const WHITE = '#e2e8f0';

/** x, y, z, width, height, depth */
const BLOCKS = [
  // the floor and two walls
  [0, -5, 0, 400, 10, 400], [0, 90, -155, 400, 180, 10], [-155, 90, 0, 10, 180, 400],
  // stairs
  [90, 10, -125, 120, 20, 50], [90, 20, -137, 120, 40, 26], [110, 30, -142, 80, 60, 16],
  // piled boxes, and a shelf on the wall
  [-115, 25, -110, 50, 50, 50], [-60, 15, -125, 30, 30, 30], [-110, 65, -115, 30, 30, 30], [-20, 110, -135, 120, 6, 30],
  [-125, 20, 30, 40, 40, 70], [60, 12, 40, 24, 24, 24],
] as const;

const createRoom = (): ModelInstance[] => BLOCKS.map(([x, y, z, width, height, depth]) => {
  const block = BoxFactory.create({size: new Vector3(width, height, depth), color: Color.fromHex(WHITE)}).instantiate();
  block.transform.position.set(x, y, z);
  return block;
});

const addControls = ({controls}: DemoContext) => ({
  getIsOn: controls.addSelect('遮蔽', ['あり', 'なし'], 'あり'),
  getRadius: controls.addSlider({label: '範囲', min: 5, max: 100, step: 1, value: 35}),
  getStrength: controls.addSlider({label: '強さ', min: 0, max: 3, step: 0.1, value: 1}),
  getSun: controls.addSlider({label: '太陽', min: 0, max: 1, step: 0.05, value: 0.4}),
});

const occlusionDemo: Demo = {
  id: 'occlusion',
  title: 'アンビエントオクルージョン',
  description: '環境光が届きにくい隅や接地面を暗くします。太陽を 0 にすると、違いがよくわかります。',
  create: async (context) => {
    const {gpu, screen, standard} = context;
    const foxPack = await loadFox();
    if (!foxPack) {
      return null;
    }
    const room = createRoom();
    const fox = foxPack.instantiate();
    fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.7);
    const things = [...room, fox];
    const camera = createCamera(new Vector3(170, 190, 300), new Vector3(-50, 0, -30));
    const light = new DirectionalLight({direction: new Vector3(-0.6, -1, -0.7), color: Color.linear(1, 1, 1)});
    const ambient = Color.linear(0.45, 0.47, 0.5);
    const {getIsOn, getRadius, getStrength, getSun} = addControls(context);
    let resources: {occlusion: AmbientOcclusion; shadow: ShadowMap} | undefined;
    const createResources = (owner: Gpu) => ({occlusion: owner.createAmbientOcclusion(screen), shadow: owner.createShadowMap()});

    return {
      packs: [foxPack, ...room.map(({pack}) => pack)],
      dispose: () => [resources?.occlusion, resources?.shadow].forEach((resource) => resource?.dispose()),
      draw: (frame, time) => {
        const {occlusion, shadow} = resources ??= createResources(gpu);
        fox.applyAnimation('Survey', time % foxPack.getAnimationDuration('Survey'));
        light.intensity = getSun();

        const shadowPass = frame.beginShadowPass({target: shadow, light, center: Vector3.zero(), radius: 300});
        standard.draw(shadowPass, things);
        shadowPass.end();

        const isOn = getIsOn() === 'あり';
        if (isOn) {
          const depthPass = frame.beginDepthPass({target: occlusion, camera, radius: getRadius(), strength: getStrength()});
          standard.draw(depthPass, things);
          depthPass.end();
        }

        const pass = frame.beginPass({
          target: screen, clear: BACKGROUND, camera, light, shadow, ambient, occlusion: isOn ? occlusion : undefined,
        });
        standard.draw(pass, things);
        pass.end();
      },
    };
  },
};

export {occlusionDemo};
