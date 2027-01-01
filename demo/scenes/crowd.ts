import {Vector3} from 'mathue';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';

const MAX_COUNT = 1000;
const COLUMNS = 40;
const SPACING = 110;

const crowdDemo: Demo = {
  id: 'crowd',
  title: 'たくさんのキツネ',
  description: '1匹ずつ違う姿勢のキツネを、まとめて描きます。描画命令は、341匹ごとに1回です。',
  create: async ({screen, standard, controls}) => {
    const pack = await loadFox();
    if (!pack) {
      return null;
    }
    const foxes = Array.from({length: MAX_COUNT}, (_, index) => {
      const fox = pack.instantiate();
      const row = Math.floor(index / COLUMNS);
      fox.transform.position.set((index % COLUMNS - (COLUMNS - 1) / 2) * SPACING, 0, -row * SPACING * 1.6);
      return fox;
    });
    const camera = createCamera(new Vector3(0, 700, 1300), new Vector3(0, 0, -500));
    const light = createSun();
    const getCount = controls.addSlider({label: '数', min: 1, max: MAX_COUNT, step: 1, value: 300});
    const duration = pack.getAnimationDuration('Run');
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        const visible = foxes.slice(0, getCount());
        visible.forEach((fox, index) => fox.applyAnimation('Run', (seconds + index * 0.137) % duration));
        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT});
        standard.draw(pass, visible);
        pass.end();
      },
    };
  },
};

export {crowdDemo};
