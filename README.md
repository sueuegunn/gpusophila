<p align="center">
  <img src="assets/icon.svg" width="200" alt="">
</p>
<h1 align="center">gpusophila</h1>

**WebGPU rendering library implemented with TypeScript.**

Pronounced as **"Gypsophila"** ( dʒɪpˈsɒfɪlə / ジプソフィラ ).

The name is a play on *Gypsophila*, the flower known as baby's breath (カスミソウ), with its beginning replaced by **GPU**. The spelling changes, but the pronunciation stays the same.

Built on top of [mathue](https://github.com/sueuegunn/mathue).

## Features

- **You decide what to draw, when, and in which order.** The library only decides how. There is no scene graph and no hidden render loop.
- **Mistakes do not stay silent.** They are type errors, or errors that tell how to fix them, instead of an empty screen.
- **No allocations in `draw()`**, so the garbage collector does not stop your animation.
- glTF models (`.gltf`) with skins and animations, shadows and ambient occlusion
- Your own WGSL for models, whole screens and compute shaders, whose inputs are declared once and typed

## Installation

```bash
npm install gpusophila mathue
```

It is an ES module for browsers with [WebGPU](https://caniuse.com/webgpu).

## Usage

```ts
import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, Gpu, PerspectiveCamera, StandardRenderer} from 'gpusophila';

const gpu = await Gpu.request();
if (!gpu) {
  throw new Error('WebGPU is not available');
}
const up = new Vector3(0, 1, 0);
// give the canvas a size in CSS
const screen = gpu.createCanvasTarget(document.querySelector('canvas')!);
const standard = new StandardRenderer(gpu);
const box = BoxFactory.create({size: Vector3.one(), color: Color.fromHex('#14b8a6')}).instantiate();
const camera = new PerspectiveCamera({
  position: new Vector3(0, 1, 3), target: Vector3.zero(), up, verticalFov: Math.PI / 4, near: 0.1, far: 100,
});
const light = new DirectionalLight({direction: new Vector3(-1, -3, -2), color: Color.linear(1, 1, 1)});
const clear = Color.fromHex('#f8fafc');

const render = (milliseconds: number): void => {
  box.transform.rotation.setAxisAndAngle(up, milliseconds / 1000);

  const frame = gpu.beginFrame();
  const pass = frame.beginPass({target: screen, camera, light, clear});
  standard.draw(pass, [box]);
  pass.end();
  frame.submit();
  requestAnimationFrame(render);
};
requestAnimationFrame(render);
```

**If an AI writes your code, let it read `node_modules/gpusophila/docs/guide.md` first.** It is the guide of the version that you installed.

## Status

This is an early version, checked only in Chrome on Windows. Updates are meant to keep your code working, including your shaders.

## Documents

- [Guide](docs/guide.md): how to use it, and the rules for speed
- [Demo](demo/scenes): one file for each feature

## Development

Requires [Bun](https://bun.sh), and [Node.js](https://nodejs.org) to measure memory allocation.

```bash
bun install
bun run check # typecheck, test, build and measure memory allocation
bun run check:browser # check what is drawn in Chrome
bun run demo # show each feature in the browser
```
