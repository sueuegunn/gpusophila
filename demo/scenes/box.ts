import {Vector3} from 'mathue';
import {BoxFactory, Color} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {BACKGROUND, UP, createCamera, createSun} from './common.ts';

const boxDemo: Demo = {
  id: 'box',
  title: '直方体',
  description: 'BoxFactory で作った直方体です。',
  create: ({screen, standard}) => {
    const pack = BoxFactory.create({size: new Vector3(2, 1, 1), color: Color.fromHex('#14b8a6')});
    const box = pack.instantiate();
    const camera = createCamera(new Vector3(0, 2, 5));
    const light = createSun();
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        box.transform.rotation.setAxisAndAngle(UP, seconds);
        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light});
        standard.draw(pass, [box]);
        pass.end();
      },
    };
  },
};

export {boxDemo};
