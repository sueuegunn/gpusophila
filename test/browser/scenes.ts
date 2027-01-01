// Runs in Chrome by `bun run check:browser`. Draws each scene, and sends the colors of its pixels to the script.
import {Vector3} from 'mathue';
import {
  BoxFactory, Color, DirectionalLight, Gpu, PerspectiveCamera, StandardRenderer, type CanvasTarget, type ColorMode,
} from '../../src/index.ts';

type Point = readonly [x: number, y: number];
type Check = {readonly name: string; readonly actual: unknown; readonly expected: unknown};

const checks: Check[] = [];
const errors: string[] = [];
const hex = Color.fromHex;
const WHITE = Color.linear(1, 1, 1);
const BLACK = Color.linear(0, 0, 0);

const cameraAt = (x: number, y: number, z: number): PerspectiveCamera => new PerspectiveCamera({
  position: new Vector3(x, y, z), target: Vector3.zero(), up: new Vector3(0, 1, 0),
  verticalFov: Math.PI / 4, near: 0.1, far: 200,
});
const front = cameraAt(0, 0, 5);
const forward = new Vector3(0, 0, -1);
const sun = new DirectionalLight({direction: forward, color: WHITE});
const noSun = new DirectionalLight({direction: forward, color: WHITE, intensity: 0});

const createTarget = (gpu: Gpu, samples: 1 | 4, hasCssSize = true): CanvasTarget => {
  const canvas = document.createElement('canvas');
  if (hasCssSize) {
    canvas.style.cssText = 'width: 300px; height: 200px';
  }
  document.body.append(canvas);
  return gpu.createCanvasTarget(canvas, {samples});
};

/** Must be called in the same task as `frame.submit()` */
const readColors = ({canvas}: CanvasTarget, points: readonly Point[]): string[] => {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d', {willReadFrequently: true})!;
  context.drawImage(canvas, 0, 0);
  return points.map(([x, y]) => {
    const {data} = context.getImageData(Math.floor(x * copy.width), Math.floor(y * copy.height), 1, 1);
    return `#${[...data.subarray(0, 3)].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  });
};

const checkColorMode = (gpu: Gpu, standard: StandardRenderer, samples: 1 | 4, colorMode: ColorMode): void => {
  const target = createTarget(gpu, samples);
  const box = BoxFactory.create({size: new Vector3(2, 1, 1), color: hex('#14b8a6')}).instantiate();
  const common = {target, camera: front, light: noSun, ambient: WHITE, colorMode};

  const frame = gpu.beginFrame();
  const pass = frame.beginPass({...common, clear: hex('#808080')});
  standard.draw(pass, [box]);
  pass.end();
  frame.beginPass({...common, clear: hex('#336699'), viewport: {x: 0.75, y: 0, width: 0.25, height: 0.25}}).end();
  frame.submit();
  checks.push({
    name: `colors are the same as CSS, and a viewport fills only itself (${colorMode}, samples ${samples})`,
    actual: readColors(target, [[0.5, 0.5], [0.02, 0.02], [0.76, 0.02], [0.74, 0.02], [0.76, 0.26]]),
    expected: ['#14b8a6', '#808080', '#336699', '#808080', '#808080'],
  });
};

const checkLight = (gpu: Gpu, standard: StandardRenderer): void => {
  const target = createTarget(gpu, 4);
  const pack = BoxFactory.create({size: Vector3.one(), color: hex('#ef4444')});
  const normal = pack.instantiate();
  normal.transform.position.set(-1, 0, 0);
  const mirrored = pack.instantiate();
  mirrored.transform.position.set(1, 0, 0);
  mirrored.transform.scale.set(-1, 1, 1);

  const readWith = (light: DirectionalLight): string[] => {
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera: front, light, ambient: BLACK, clear: WHITE});
    standard.draw(pass, [normal, mirrored]);
    pass.end();
    frame.submit();
    return readColors(target, [[1 / 3, 0.5], [2 / 3, 0.5]]);
  };
  checks.push(
    {name: 'a face toward the light has its own color, even if mirrored', actual: readWith(sun), expected: ['#ef4444', '#ef4444']},
    {name: 'no light and no ambient is black', actual: readWith(noSun), expected: ['#000000', '#000000']},
  );
};

const checkDepth = (gpu: Gpu, standard: StandardRenderer): void => {
  const target = createTarget(gpu, 4);
  const near = BoxFactory.create({size: Vector3.one(), color: hex('#14b8a6')}).instantiate();
  const far = BoxFactory.create({size: Vector3.one(), color: hex('#ef4444')}).instantiate();
  far.transform.position.set(0, 0, -2);
  const frame = gpu.beginFrame();
  const pass = frame.beginPass({target, camera: front, light: noSun, ambient: WHITE, clear: BLACK});
  standard.draw(pass, [near, far]);
  pass.end();
  frame.submit();
  checks.push({name: 'the nearer box hides the other', actual: readColors(target, [[0.5, 0.5]]), expected: ['#14b8a6']});
};

/** More instances than a buffer chunk has. Each fills its own cell of the grid. */
const checkManyInstances = (gpu: Gpu, standard: StandardRenderer): void => {
  const columns = 60;
  const rows = 40;
  const target = createTarget(gpu, 1);
  const pack = BoxFactory.create({size: Vector3.one(), color: hex('#14b8a6')});
  const instances = Array.from({length: columns * rows}, (_, index) => {
    const instance = pack.instantiate();
    instance.transform.position.set(index % columns - (columns - 1) / 2, Math.floor(index / columns) - (rows - 1) / 2, 0);
    return instance;
  });
  // the grid fills the view at the distance of its front faces
  const camera = cameraAt(0, 0, rows / 2 / Math.tan(Math.PI / 8) + 0.5);
  const frame = gpu.beginFrame();
  const pass = frame.beginPass({target, camera, light: noSun, ambient: WHITE, clear: BLACK});
  standard.draw(pass, instances);
  pass.end();
  frame.submit();
  const points = instances.map((_, index): Point => [
    (index % columns + 0.5) / columns, (Math.floor(index / columns) + 0.5) / rows,
  ]);
  const missing = readColors(target, points).filter((color) => color !== '#14b8a6').length;
  checks.push({name: `every one of ${instances.length} instances is drawn`, actual: missing, expected: 0});
};

const checkCanvasSize = (gpu: Gpu): void => {
  const target = createTarget(gpu, 4, false);
  const widths = [1, 2, 3].map(() => {
    const frame = gpu.beginFrame();
    frame.beginPass({target, camera: front, light: sun}).end();
    frame.submit();
    return target.canvas.width;
  });
  const expected = 300 * devicePixelRatio;
  checks.push({name: 'a canvas without CSS does not grow', actual: widths, expected: [expected, expected, expected]});
};

const main = async (): Promise<void> => {
  const gpu = await Gpu.request();
  if (!gpu) {
    errors.push('Gpu.request() returned null');
    return;
  }
  gpu.device.addEventListener('uncapturederror', ({error}) => errors.push(error.message));
  const standard = new StandardRenderer(gpu);
  for (const samples of [1, 4] as const) {
    for (const colorMode of ['linear', 'srgbBlend', 'srgb'] as const) {
      checkColorMode(gpu, standard, samples, colorMode);
    }
  }
  checkLight(gpu, standard);
  checkDepth(gpu, standard);
  checkManyInstances(gpu, standard);
  checkCanvasSize(gpu);
  // errors of WebGPU arrive later
  await gpu.device.queue.onSubmittedWorkDone();
  gpu.dispose();
};

main()
  .catch((error: unknown) => errors.push(String(error)))
  .finally(() => fetch('/result', {method: 'POST', body: JSON.stringify({checks, errors})}));
