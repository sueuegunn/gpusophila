import type {AssetPack, CanvasTarget, Frame, Gpu, StandardRenderer} from '../src/index.ts';
import type {Controls} from './Controls.ts';

type DemoContext = {
  readonly gpu: Gpu;
  readonly screen: CanvasTarget;
  readonly standard: StandardRenderer;
  readonly controls: Controls;
};

type Scene = {
  /** Released when another tab is opened */
  readonly packs: readonly AssetPack[];
  /** Frees what is not a pack. Called only if it was drawn, so create such things in `draw()`. */
  readonly dispose?: () => void;
  /** Draws one frame. The seconds are counted from when the tab was opened. */
  readonly draw: (frame: Frame, seconds: number) => void;
};

/** One tab */
type Demo = {
  /** Used in the address, such as `/#box` */
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** `null` if something could not be loaded, and then the reason is in the console */
  readonly create: (context: DemoContext) => Scene | Promise<Scene | null>;
};

export type {Demo, DemoContext, Scene};
