import {Vector3} from 'mathue';
import {Color} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';

const MAP_BACKGROUND = Color.fromHex('#cbd5e1');

const viewportDemo: Demo = {
  id: 'viewport',
  title: '画面の分割',
  description: '同じキツネを、2つのカメラで描きます。右上は真上から見た小窓です。',
  create: async ({screen, standard}) => {
    const pack = await loadFox();
    if (!pack) {
      return null;
    }
    const fox = pack.instantiate();
    const up = new Vector3(0, 1, 0);
    const camera = createCamera(new Vector3(0, 240, 620), new Vector3(0, 70, 0));
    const mapCamera = createCamera(new Vector3(0, 700, 0));
    const light = createSun();
    const duration = pack.getAnimationDuration('Run');
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        // runs in a circle, facing the direction of movement
        const angle = seconds * 0.9;
        fox.transform.position.set(Math.sin(angle) * 130, 0, Math.cos(angle) * 130);
        fox.transform.rotation.setAxisAndAngle(up, angle + Math.PI / 2);
        fox.applyAnimation('Run', seconds % duration);

        const main = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT});
        standard.draw(main, [fox]);
        main.end();
        const map = frame.beginPass({
          target: screen, clear: MAP_BACKGROUND, camera: mapCamera, light, ambient: AMBIENT,
          viewport: {x: 0.7, y: 0.08, width: 0.27, height: 0.35},
        });
        standard.draw(map, [fox]);
        map.end();
      },
    };
  },
};

export {viewportDemo};
