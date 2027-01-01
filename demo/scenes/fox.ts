import {Vector3} from 'mathue';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';

const foxDemo: Demo = {
  id: 'fox',
  title: 'キツネのアニメーション',
  description: 'glTF のモデルです。スキンとアニメーションで動きます。',
  create: async ({screen, standard, controls}) => {
    const pack = await loadFox();
    if (!pack) {
      return null;
    }
    const fox = pack.instantiate();
    fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.9);
    const camera = createCamera(new Vector3(0, 90, 260), new Vector3(0, 30, 0));
    const light = createSun();
    const getName = controls.addSelect('動き', pack.animationNames, 'Walk');
    const getSpeed = controls.addSlider({label: '速さ', min: 0, max: 2, step: 0.1, value: 1});

    // added up, so that changing the speed does not jump to another pose
    let time = 0;
    let previous = 0;
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        time += (seconds - previous) * getSpeed();
        previous = seconds;
        const name = getName();
        fox.applyAnimation(name, time % pack.getAnimationDuration(name));

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT});
        standard.draw(pass, [fox]);
        pass.end();
      },
    };
  },
};

export {foxDemo};
