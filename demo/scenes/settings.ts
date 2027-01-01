import {Vector3} from 'mathue';
import {BoxFactory, Color, type CanvasTarget, type Gpu} from '../../src/index.ts';
import type {Controls} from '../Controls.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';
import {loadPanel} from './panel.ts';

const SHADOW_SAMPLES = {'1': 1, '9': 9, '25': 25} as const;
const GROUND_SIZE = 1600;

/** Squares of two colors */
const createTiles = (): string => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2048;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#f1f5f9';
  context.fillRect(0, 0, 2048, 2048);
  context.fillStyle = '#64748b';
  for (let i = 0; i < 64 * 64; i++) {
    const [x, y] = [i % 64, Math.floor(i / 64)];
    if ((x + y) % 2 === 0) {
      context.fillRect(x * 32, y * 32, 32, 32);
    }
  }
  return canvas.toDataURL();
};

/** Returns a function that applies what is chosen, and gets the settings of a pass */
const addSettings = (controls: Controls, gpu: Gpu, screen: CanvasTarget) => {
  const getSamples = controls.addSelect('MSAA', ['1', '4'], '4');
  const getPixelRatio = controls.addSlider({label: '解像度', min: 0.1, max: 2, step: 0.1, value: 2});
  const getAnisotropy = controls.addSelect('異方性', ['1', '2', '4', '8', '16'], '1');
  const getShadowSamples = controls.addSelect('影のぼかし', Object.keys(SHADOW_SAMPLES), '9');
  return () => {
    screen.samples = getSamples() === '1' ? 1 : 4;
    screen.maxPixelRatio = getPixelRatio();
    gpu.maxAnisotropy = Number(getAnisotropy());
    return {shadowSamples: SHADOW_SAMPLES[getShadowSamples() as keyof typeof SHADOW_SAMPLES]};
  };
};

/** Something that shows the difference of each setting */
const loadThings = async () => {
  const groundPack = await loadPanel({color: [1, 1, 1, 1], alphaMode: 'OPAQUE', texture: createTiles()});
  const foxPack = await loadFox();
  if (!groundPack || !foxPack) {
    return null;
  }
  const ground = groundPack.instantiate();
  ground.transform.rotation.rotateX(-Math.PI / 2);
  ground.transform.scale.set(GROUND_SIZE / 2, GROUND_SIZE / 2, 1);
  const pillarPack = BoxFactory.create({size: new Vector3(30, 100, 30), color: Color.fromHex('#14b8a6')});
  const pillar = pillarPack.instantiate();
  pillar.transform.position.set(-30, 50, -40);
  const fox = foxPack.instantiate();
  fox.transform.position.set(90, 0, 50);
  fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), -0.6);
  return {packs: [groundPack, pillarPack, foxPack], ground, pillar, fox};
};

const settingsDemo: Demo = {
  id: 'settings',
  title: '描画の設定',
  description: 'MSAA は輪郭、異方性は遠くの地面、影のぼかしは影の縁で違いがわかります。',
  create: async ({gpu, screen, standard, controls}) => {
    const things = await loadThings();
    if (!things) {
      return null;
    }
    const {packs, ground, pillar, fox} = things;
    const casters = [pillar, fox];
    const camera = createCamera(new Vector3(0, 70, 260), new Vector3(0, 30, 0));
    const light = createSun();
    light.direction.set(1, -1.4, -0.3);
    const duration = fox.pack.getAnimationDuration('Survey');
    const applySettings = addSettings(controls, gpu, screen);
    const shadow = {center: Vector3.zero(), radius: 250};
    // created when it is first drawn, so that nothing is left if another tab is opened before that
    let map: ReturnType<Gpu['createShadowMap']> | null = null;
    return {
      packs,
      dispose: () => {
        map?.dispose();
        // the other tabs share them
        Object.assign(screen, {samples: 4, maxPixelRatio: 2});
        gpu.maxAnisotropy = 1;
      },
      draw: (frame, seconds) => {
        const settings = applySettings();
        fox.applyAnimation('Survey', seconds % duration);
        map ??= gpu.createShadowMap({size: 1024});
        const shadowPass = frame.beginShadowPass({target: map, light, ...shadow});
        standard.draw(shadowPass, casters);
        shadowPass.end();

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT, shadow: map, ...settings});
        standard.draw(pass, [...casters, ground]);
        pass.end();
      },
    };
  },
};

export {settingsDemo};
