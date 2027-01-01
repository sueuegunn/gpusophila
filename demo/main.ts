import {Controls} from './Controls.ts';
import type {Demo} from './Demo.ts';
import {alphaDemo} from './scenes/alpha.ts';
import {blendDemo} from './scenes/blend.ts';
import {bloomDemo} from './scenes/bloom.ts';
import {boxDemo} from './scenes/box.ts';
import {colorModeDemo} from './scenes/colorMode.ts';
import {crowdDemo} from './scenes/crowd.ts';
import {firefliesDemo} from './scenes/fireflies.ts';
import {foxDemo} from './scenes/fox.ts';
import {grassDemo} from './scenes/grass.ts';
import {occlusionDemo} from './scenes/occlusion.ts';
import {seeThroughDemo} from './scenes/seeThrough.ts';
import {settingsDemo} from './scenes/settings.ts';
import {shadowDemo} from './scenes/shadow.ts';
import {viewportDemo} from './scenes/viewport.ts';
import {waterDemo} from './scenes/water.ts';
import {Stage} from './Stage.ts';

// add a demo here to show its tab
const DEMOS: readonly Demo[] = [
  boxDemo, foxDemo, blendDemo, crowdDemo, shadowDemo, occlusionDemo, waterDemo, grassDemo, firefliesDemo, bloomDemo, seeThroughDemo, settingsDemo, alphaDemo, colorModeDemo, viewportDemo,
];

const find = (selector: string): HTMLElement => document.querySelector<HTMLElement>(selector)!;

const showStatus = (text: string): void => {
  find('#status').textContent = text;
};

const createStage = (): Promise<Stage | null> => Stage.create({
  parent: find('#panel'),
  onLost: () => showStatus('GPU との接続が切れました。ページを再読み込みしてください。'),
  onFps: (fps) => {
    find('#fps').textContent = `${fps} fps`;
  },
});

const createTab = (id: string, title: string): HTMLButtonElement => {
  const tab = document.createElement('button');
  tab.textContent = title;
  tab.role = 'tab';
  tab.addEventListener('click', () => {
    location.hash = id;
  });
  find('#tabs').append(tab);
  return tab;
};

/** Shows the tab in the address. The home, which is `null`, uses neither the GPU nor a render loop. */
class DemoViewer {
  private readonly tabs: ReadonlyMap<Demo | null, HTMLButtonElement>;
  private demo: Demo | null;
  /** Controls of the open tab, which are new each time a tab is opened */
  private controls: HTMLElement | null;
  /** Exists only while a demo is open */
  private stage: Promise<Stage | null> | null;

  constructor() {
    this.tabs = new Map<Demo | null, HTMLButtonElement>([
      [null, createTab('', 'ホーム')],
      ...DEMOS.map((demo) => [demo, createTab(demo.id, demo.title)] as const),
    ]);
    this.demo = null;
    this.controls = null;
    this.stage = null;
    this.show(null);
  }

  async open(): Promise<void> {
    const demo = DEMOS.find(({id}) => `#${id}` === location.hash) ?? null;
    if (demo === this.demo) {
      return;
    }
    this.demo = demo;
    const controls = this.show(demo);
    if (demo) {
      await this.play(demo, controls);
    } else {
      this.leave();
    }
  }

  private async play(demo: Demo, controls: HTMLElement): Promise<void> {
    this.stage ??= createStage();
    const stage = await this.stage;
    // another tab was opened while waiting, or this one was opened again
    if (controls !== this.controls) {
      return;
    }
    if (!stage) {
      this.stage = null;
      showStatus('このブラウザでは WebGPU を使えません。');
      return;
    }
    stage.stop();
    const {gpu, screen, standard} = stage;
    const scene = await demo.create({gpu, screen, standard, controls: new Controls(controls)});
    // a scene that is not played has nothing on the GPU to release
    if (controls !== this.controls) {
      return;
    }
    showStatus(scene ? '' : '読み込めませんでした。理由はコンソールに出ています。');
    if (scene) {
      stage.play(scene);
    }
  }

  private show(demo: Demo | null): HTMLElement {
    this.tabs.forEach((tab, key) => tab.setAttribute('aria-selected', String(key === demo)));
    find('#home').hidden = demo !== null;
    find('#info').hidden = find('#fps').hidden = demo === null;
    find('#fps').textContent = '';
    find('#description').textContent = demo?.description ?? '';
    showStatus(demo ? '読み込み中…' : '');

    const controls = document.createElement('div');
    controls.id = 'controls';
    find('#controls').replaceWith(controls);
    this.controls = controls;
    return controls;
  }

  private leave(): void {
    void this.stage?.then((stage) => stage?.dispose());
    this.stage = null;
  }
}

const viewer = new DemoViewer();
window.addEventListener('hashchange', () => void viewer.open());
void viewer.open();
