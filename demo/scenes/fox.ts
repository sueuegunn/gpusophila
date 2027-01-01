import {Vector3} from 'mathue';
import type {ModelInstance} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, createSun, loadFox} from './common.ts';

/** Changes smoothly to another animation, even in the middle of another change */
class AnimationFader {
  private readonly instance: ModelInstance;
  /** From 0 to 1 for each animation */
  private readonly weights: Map<string, number>;

  constructor(instance: ModelInstance, initial: string) {
    this.instance = instance;
    this.weights = new Map(instance.pack.animationNames.map((name) => [name, name === initial ? 1 : 0]));
  }

  /** `step` is how much the weights change, from 0 to 1 */
  update(name: string, time: number, step: number): void {
    const {instance, weights} = this;
    let total = 0;
    for (const [key, previous] of weights) {
      const weight = Math.min(Math.max(previous + (key === name ? step : -step), 0), 1);
      weights.set(key, weight);
      if (weight === 0) {
        continue;
      }
      const seconds = time % instance.pack.getAnimationDuration(key);
      total += weight;
      if (total === weight) {
        instance.applyAnimation(key, seconds);
      } else {
        instance.blendAnimation(key, seconds, weight / total);
      }
    }
  }
}

const foxDemo: Demo = {
  id: 'fox',
  title: 'キツネのアニメーション',
  description: 'glTF のモデルです。動きを変えると、前の動きから滑らかに切り替わります。',
  create: async ({screen, standard, controls}) => {
    const pack = await loadFox();
    if (!pack) {
      return null;
    }
    const fox = pack.instantiate();
    fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.9);
    const camera = createCamera(new Vector3(0, 90, 260), new Vector3(0, 30, 0));
    const light = createSun();
    const fader = new AnimationFader(fox, 'Walk');
    const getName = controls.addSelect('動き', pack.animationNames, 'Walk');
    const getSpeed = controls.addSlider({label: '速さ', min: 0, max: 2, step: 0.1, value: 1});
    const getFade = controls.addSlider({label: '切替の秒数', min: 0, max: 2, step: 0.1, value: 0.3});

    // added up, so that changing the speed does not jump to another pose
    let time = 0;
    let previous = 0;
    return {
      packs: [pack],
      draw: (frame, seconds) => {
        const elapsed = seconds - previous;
        previous = seconds;
        time += elapsed * getSpeed();
        const fade = getFade();
        fader.update(getName(), time, fade > 0 ? Math.min(elapsed / fade, 1) : 1);

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, ambient: AMBIENT});
        standard.draw(pass, [fox]);
        pass.end();
      },
    };
  },
};

export {foxDemo};
