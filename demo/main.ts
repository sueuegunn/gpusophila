import {Gpu, StandardRenderer} from '../src/index.ts';
import {Controls} from './Controls.ts';
import type {Demo, Scene} from './Demo.ts';
import {alphaDemo} from './scenes/alpha.ts';
import {boxDemo} from './scenes/box.ts';
import {colorModeDemo} from './scenes/colorMode.ts';
import {crowdDemo} from './scenes/crowd.ts';
import {foxDemo} from './scenes/fox.ts';
import {viewportDemo} from './scenes/viewport.ts';

// add a demo here to show its tab
const DEMOS: readonly Demo[] = [boxDemo, foxDemo, crowdDemo, alphaDemo, colorModeDemo, viewportDemo];

const find = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const status = find('#status');

const createTabs = (): Map<Demo, HTMLButtonElement> => new Map(DEMOS.map((demo) => {
  const tab = document.createElement('button');
  tab.textContent = demo.title;
  tab.role = 'tab';
  tab.addEventListener('click', () => {
    location.hash = demo.id;
  });
  find('#tabs').append(tab);
  return [demo, tab];
}));

/** Shows the tab in the address, and keeps only its scene */
class DemoViewer {
  private readonly gpu: Gpu;
  private readonly screen;
  private readonly standard: StandardRenderer;
  private readonly tabs: Map<Demo, HTMLButtonElement>;
  private demo: Demo | null;
  /** Controls of the open tab, which are new each time a tab is opened */
  private parent: HTMLElement | null;
  private scene: Scene | null;
  private startedAt: number;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.screen = gpu.createCanvasTarget(find<HTMLCanvasElement>('canvas'), {maxPixelRatio: 2});
    this.standard = new StandardRenderer(gpu);
    this.tabs = createTabs();
    this.demo = null;
    this.parent = null;
    this.scene = null;
    this.startedAt = 0;
  }

  async open(): Promise<void> {
    const demo = DEMOS.find(({id}) => `#${id}` === location.hash) ?? DEMOS[0];
    if (demo === this.demo) {
      return;
    }
    this.close();
    this.demo = demo;
    this.tabs.forEach((tab, {id}) => tab.setAttribute('aria-selected', String(id === demo.id)));
    find('#description').textContent = demo.description;
    status.textContent = '読み込み中…';

    // a new parent for each tab, because an old one may still be loading
    const parent = document.createElement('div');
    parent.id = 'controls';
    find('#controls').replaceWith(parent);
    this.parent = parent;
    const {gpu, screen, standard} = this;
    const scene = await demo.create({gpu, screen, standard, controls: new Controls(parent)});
    if (parent !== this.parent) {
      // another tab was opened while loading, or this one was opened again
      scene?.packs.forEach((pack) => gpu.release(pack));
      return;
    }
    this.scene = scene;
    this.startedAt = performance.now();
    status.textContent = scene ? '' : '読み込めませんでした。理由はコンソールに出ています。';
  }

  private close(): void {
    this.scene?.packs.forEach((pack) => this.gpu.release(pack));
    this.scene = null;
  }

  draw(now: number): void {
    if (this.scene) {
      const frame = this.gpu.beginFrame();
      this.scene.draw(frame, Math.max(now - this.startedAt, 0) / 1000);
      frame.submit();
    }
  }
}

const createFpsCounter = (): (now: number) => void => {
  let frames = 0;
  let since = performance.now();
  return (now) => {
    frames++;
    if (now - since >= 500) {
      find('#fps').textContent = `${Math.round(frames * 1000 / (now - since))} fps`;
      frames = 0;
      since = now;
    }
  };
};

const main = async (): Promise<void> => {
  const gpu = await Gpu.request({
    onLost: () => {
      status.textContent = 'GPU との接続が切れました。ページを再読み込みしてください。';
    },
  });
  if (!gpu) {
    status.textContent = 'このブラウザでは WebGPU を使えません。';
    return;
  }

  const viewer = new DemoViewer(gpu);
  const countFrame = createFpsCounter();
  const render = (now: number): void => {
    requestAnimationFrame(render);
    viewer.draw(now);
    countFrame(now);
  };
  window.addEventListener('hashchange', () => void viewer.open());
  void viewer.open();
  requestAnimationFrame(render);
};

void main();
