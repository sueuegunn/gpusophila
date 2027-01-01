# Guide

How to use gpusophila, and the rules that decide whether your code is correct and fast. The library decides *how* to draw. You decide *what* to draw, *when*, and *in which order*.

Complete programs are in [examples/box/main.ts](../examples/box/main.ts) and [examples/fox/main.ts](../examples/fox/main.ts).

## What you manage

| Object | How to get it | How to free it |
|---|---|---|
| `Gpu` | `await Gpu.request()` or `Gpu.create(device)` | `gpu.dispose()` frees everything below too |
| `CanvasTarget` | `gpu.createCanvasTarget(canvas)` | `target.dispose()` |
| `StandardRenderer` | `new StandardRenderer(gpu)` | `standard.dispose()` |
| `AssetPack` | `await GltfLoader.load(url)` or `BoxFactory.create({size, color})` | `gpu.release(pack)` |
| `ModelInstance` | `pack.instantiate()` | Nothing to do. It has no GPU resources. |

- `Gpu.request()` returns `null` if WebGPU is not available. The reason is in the console.
- `GltfLoader.load()` also returns `null` with the reason in the console. See [glTF](#gltf).
- If the device is lost, `onLost` is called once. After that every call does nothing, so your loop may keep running.
- A `Gpu` shares nothing with another `Gpu`. Mixing them throws an error.

## One frame

```ts
const frame = gpu.beginFrame();
const pass = frame.beginPass({target: screen, camera, light, clear: Color.fromHex('#f8fafc')});
standard.draw(pass, instances);
pass.end();
frame.submit();
```

- `draw()` uses the values at the time of the call. You may move an instance and draw it again in the same frame.
- `beginPass()` also reads the camera and the light only once. Changes after it apply to the next pass.
- Mistakes such as drawing after `pass.end()` throw an error that tells how to fix them.

## Passes

| Option | Meaning | Default |
|---|---|---|
| `target` | Where to draw | Required |
| `camera` | One for each pass. Its aspect ratio follows the viewport. | Required |
| `light` | The sun. `intensity: 0` turns it off, which makes things dark. | Required |
| `ambient` | Light that reaches every face equally | Weak white |
| `clear` | Fills the viewport before drawing. Without it, the pass is drawn over the previous ones, or over black if it is the first of the frame. | None |
| `viewport` | `{x, y, width, height}` in ratios from 0 to 1, from the top left | Whole target |
| `colorMode` | See [Colors](#colors) | `linear` |

- The depth is reset for each pass, so things in a later pass are never hidden by an earlier one.
- To see the original colors without lighting, use `intensity: 0` and `ambient: Color.linear(1, 1, 1)`.

Use one pass for each view, such as a split screen or a minimap:

```ts
for (const {camera, viewport} of views) {
  const pass = frame.beginPass({target: screen, camera, light, viewport, clear: sky});
  standard.draw(pass, instances);
  pass.end();
}
```

## glTF

`GltfLoader.load()` reads the default scene of a `.gltf` or `.glb` file: nodes, meshes, base colors and their textures, samplers, `doubleSided` and `alphaMode`. Skins, animations, morph targets, vertex colors and other textures are not supported yet. The console tells what was ignored.

## Transparency

Within one `draw()`, materials whose `alphaMode` is `BLEND` are drawn after all others, in the order of your array. For the right picture:

1. Sort the instances that blend **from far to near**.
2. Call `draw()` for solid things first, if you call it more than once in a pass.

`MASK` cuts pixels out instead of blending, so its order does not matter.

## Rules for speed

Breaking these is not an error. It is only slower.

1. **Put instances of the same pack side by side, in one `draw()`.** Consecutive instances of a pack take one draw call for each primitive, even if their positions and poses differ. `[fox, fox, tree, tree]` is better than `[fox, tree, fox, tree]`. The library never reorders them, because the order is yours.
2. **Create packs once, and instances from them.** GPU resources are made once for each pack, not for each instance.
3. **Put nearer solid things first** if they hide many others. The GPU skips the hidden pixels.
4. **Skip what the camera can not see.** The library draws everything you pass.
5. **Use few passes.** Each pass has a fixed cost, and its instances are sent to the GPU again.
6. **Limit the pixels on high-resolution screens** with `createCanvasTarget(canvas, {maxPixelRatio: 2})`, or turn MSAA off with `samples: 1`.

The first `draw()` of a new combination of renderer and target compiles a shader, and that of a new pack sends its data and textures to the GPU, so those frames may take longer.

## Canvas

The canvas follows its size in CSS at the first pass of each frame. Do not set `canvas.width` and `canvas.height` yourself. Only an `OffscreenCanvas` keeps the size that you set.

## Colors

- `Color.fromHex('#808080')` is the same color as in CSS.
- `Color.linear(0.5, 0.5, 0.5)` is half the amount of light, and looks brighter than `#808080`. Use it for lights.

| `colorMode` | Lighting | Blending |
|---|---|---|
| `linear` | Linear | Linear |
| `srgbBlend` | Linear | sRGB, like CSS |
| `srgb` | sRGB | sRGB |

## Conventions

Right-handed coordinates, angles in radians, and counterclockwise front faces. Vectors, quaternions and matrices are those of [mathue](https://github.com/sueuegunn/mathue). Mutate them in place: `instance.transform.position.set(1, 0, 0)`.
