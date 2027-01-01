import {Gpu, StandardRenderer, type AssetPack, type CanvasTarget} from '../src/index.ts';
import type {Scene} from './Demo.ts';

type StageOptions = {
  readonly parent: HTMLElement;
  readonly onLost: () => void;
  readonly onFps: (fps: number) => void;
};

/** Everything that uses the GPU, and the render loop. Nothing of it remains after `dispose()`. */
class Stage {
  readonly screen: CanvasTarget;
  readonly standard: StandardRenderer;
  private readonly gpu: Gpu;
  private readonly canvas: HTMLCanvasElement;
  private readonly onFps: StageOptions['onFps'];
  private scene: Scene | null;
  private request: number;

  private constructor(gpu: Gpu, {parent, onFps}: StageOptions) {
    this.canvas = document.createElement('canvas');
    parent.prepend(this.canvas);
    this.gpu = gpu;
    this.screen = gpu.createCanvasTarget(this.canvas, {maxPixelRatio: 2});
    this.standard = new StandardRenderer(gpu);
    this.onFps = onFps;
    this.scene = null;
    this.request = 0;
  }

  static async create(options: StageOptions): Promise<Stage | null> {
    const gpu = await Gpu.request({onLost: options.onLost});
    return gpu && new Stage(gpu, options);
  }

  play(scene: Scene): void {
    this.stop();
    this.scene = scene;
    const startedAt = performance.now();
    let frames = 0;
    let countedAt = startedAt;
    const render = (now: number): void => {
      this.request = requestAnimationFrame(render);
      const frame = this.gpu.beginFrame();
      // the first time may be a little before the start
      scene.draw(frame, Math.max(now - startedAt, 0) / 1000);
      frame.submit();

      frames++;
      if (now - countedAt >= 500) {
        this.onFps(Math.round(frames * 1000 / (now - countedAt)));
        frames = 0;
        countedAt = now;
      }
    };
    this.request = requestAnimationFrame(render);
  }

  /** Stops the loop, and releases what the scene had */
  stop(): void {
    cancelAnimationFrame(this.request);
    this.release(this.scene?.packs ?? []);
    this.scene = null;
  }

  private release(packs: readonly AssetPack[]): void {
    packs.forEach((pack) => this.gpu.release(pack));
  }

  dispose(): void {
    this.stop();
    this.gpu.dispose();
    this.canvas.remove();
  }
}

export {Stage};
