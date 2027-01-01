import {Vector3} from 'mathue';
import {BoxFactory, Color} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {BACKGROUND, UP, createCamera, createSun} from './common.ts';
import {loadPanel} from './panel.ts';

const COLOR_MODES = ['linear', 'srgbBlend', 'srgb'] as const;

const colorModeDemo: Demo = {
  id: 'color-mode',
  title: 'colorMode の比較',
  description: '左から linear、srgbBlend、srgb です。陰の暗さと、半透明の重なり方が違います。',
  create: async ({screen, standard}) => {
    const glassPack = await loadPanel({color: [0.9, 0.05, 0.05, 0.5], alphaMode: 'BLEND'});
    if (!glassPack) {
      return null;
    }
    const boxPack = BoxFactory.create({size: new Vector3(1.5, 1.5, 1.5), color: Color.fromHex('#14b8a6')});
    const box = boxPack.instantiate();
    const glass = glassPack.instantiate();
    glass.transform.position.set(0.5, -0.5, 1.4);
    glass.transform.scale.set(0.6, 0.6, 1);
    const camera = createCamera(new Vector3(0, 1, 7));
    const light = createSun();
    return {
      packs: [glassPack, boxPack],
      draw: (frame, seconds) => {
        box.transform.rotation.setAxisAndAngle(UP, seconds / 2);
        COLOR_MODES.forEach((colorMode, index) => {
          const viewport = {x: index / 3, y: 0, width: 1 / 3, height: 1};
          const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, viewport, colorMode});
          standard.draw(pass, [box, glass]);
          pass.end();
        });
      },
    };
  },
};

export {colorModeDemo};
