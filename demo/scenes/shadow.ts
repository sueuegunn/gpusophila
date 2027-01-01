import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, type Gpu, type ShadowMap} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, UP, createCamera, loadFox} from './common.ts';

const SIZES = ['512', '1024', '2048', '4096'];
const ORBIT = 130;
const CENTER = Vector3.zero();

/** Shadow maps by their size, each of which is created when it is first chosen */
class ShadowMaps {
  private readonly gpu: Gpu;
  private readonly maps: Map<string, ShadowMap>;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.maps = new Map();
  }

  get(size: string): ShadowMap {
    const map = this.maps.get(size) ?? this.gpu.createShadowMap({size: Number(size)});
    this.maps.set(size, map);
    return map;
  }

  dispose(): void {
    this.maps.forEach((map) => map.dispose());
  }
}

const createBoxes = () => {
  const groundPack = BoxFactory.create({size: new Vector3(900, 10, 900), color: Color.fromHex('#cbd5e1')});
  const pillarPack = BoxFactory.create({size: new Vector3(40, 120, 40), color: Color.fromHex('#14b8a6')});
  const ground = groundPack.instantiate();
  ground.transform.position.set(0, -5, 0);
  const pillar = pillarPack.instantiate();
  pillar.transform.position.set(0, 60, 0);
  return {packs: [groundPack, pillarPack], ground, pillar};
};

const shadowDemo: Demo = {
  id: 'shadow',
  title: '影',
  description: '範囲を広げると、遠くまで影が付くかわりに粗くなります。影マップを大きくすると細かくなります。',
  create: async ({gpu, screen, standard, controls}) => {
    const foxPack = await loadFox();
    if (!foxPack) {
      return null;
    }
    const {packs, ground, pillar} = createBoxes();
    const fox = foxPack.instantiate();
    const things = [pillar, fox];
    const camera = createCamera(new Vector3(0, 300, 520), new Vector3(0, 20, 0));
    const light = new DirectionalLight({direction: new Vector3(0, -1, 0), color: Color.linear(1, 1, 1)});
    const duration = foxPack.getAnimationDuration('Run');
    const shadowMaps = new ShadowMaps(gpu);
    const getRadius = controls.addSlider({label: '影の範囲', min: 100, max: 3000, step: 50, value: 350});
    const getSize = controls.addSelect('影マップ', SIZES, '2048');
    const getSunAngle = controls.addSlider({label: '光の向き', min: 0, max: 360, step: 1, value: 300});

    return {
      packs: [...packs, foxPack],
      dispose: () => shadowMaps.dispose(),
      draw: (frame, seconds) => {
        const angle = seconds * 0.9;
        fox.transform.position.set(Math.sin(angle) * ORBIT, 0, Math.cos(angle) * ORBIT);
        fox.transform.rotation.setAxisAndAngle(UP, angle + Math.PI / 2);
        fox.applyAnimation('Run', seconds % duration);
        const sun = getSunAngle() * Math.PI / 180;
        light.direction.set(Math.cos(sun), -1, Math.sin(sun));

        const shadow = shadowMaps.get(getSize());
        const shadowPass = frame.beginShadowPass({target: shadow, light, center: CENTER, radius: getRadius()});
        standard.draw(shadowPass, things);
        shadowPass.end();

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, shadow, ambient: AMBIENT});
        standard.draw(pass, [...things, ground]);
        pass.end();
      },
    };
  },
};

export {shadowDemo};
