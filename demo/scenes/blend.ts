import {Vector3} from 'mathue';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';

const blendDemo: Demo = {
  id: 'blend',
  title: '動きのブレンド',
  description: '左は歩く、右は走る、中央は2つを混ぜた動きです。',
  create: async ({screen, standard, controls}) => {
    const pack = await loadFox();
    if (!pack) {
      return null;
    }
    const foxes = [-120, 0, 120].map((x) => {
      const fox = pack.instantiate();
      fox.transform.position.set(x, 0, 0);
      fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.9);
      return fox;
    });
    const [walking, blended, running] = foxes;
    const camera = createCamera(new Vector3(0, 130, 400), new Vector3(0, 30, 0));
    const light = createSun();
    const getWeight = controls.addSlider({label: '走る割合', min: 0, max: 1, step: 0.01, value: 0.5});
    const walkDuration = pack.getAnimationDuration('Walk');
    const runDuration = pack.getAnimationDuration('Run');

    // the progress of a step from 0 to 1, which both animations share so that the feet match
    let phase = 0;
    let previous = 0;
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        const weight = getWeight();
        phase = (phase + (seconds - previous) / (walkDuration + (runDuration - walkDuration) * weight)) % 1;
        previous = seconds;
        walking.applyAnimation('Walk', phase * walkDuration);
        running.applyAnimation('Run', phase * runDuration);
        blended.applyAnimation('Walk', phase * walkDuration);
        blended.blendAnimation('Run', phase * runDuration, weight);

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT});
        standard.draw(pass, foxes);
        pass.end();
      },
    };
  },
};

export {blendDemo};
