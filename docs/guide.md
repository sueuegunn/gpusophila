# Guide

How to use gpusophila, and the rules that decide whether your code is correct and fast. The library decides *how* to draw. You decide *what* to draw, *when*, and *in which order*.

## A complete program

```ts
import {Vector3} from 'mathue';
import {Color, DirectionalLight, GltfLoader, Gpu, PerspectiveCamera, StandardRenderer} from 'gpusophila';

const main = async (): Promise<void> => {
  const gpu = await Gpu.request();
  const foxPack = await GltfLoader.load('/fox.gltf');
  if (!gpu || !foxPack) {
    return; // the reason is in the console
  }

  const screen = gpu.createCanvasTarget(document.querySelector('canvas')!);
  const standard = new StandardRenderer(gpu);
  const fox = foxPack.instantiate();
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 90, 260),
    target: new Vector3(0, 30, 0),
    up: new Vector3(0, 1, 0),
    verticalFov: Math.PI / 4,
    near: 1,
    far: 1000,
  });
  const light = new DirectionalLight({direction: new Vector3(-1, -2, -2), color: Color.linear(1, 1, 1)});
  const clear = Color.fromHex('#f8fafc');
  const duration = foxPack.getAnimationDuration('Walk');

  const render = (milliseconds: number): void => {
    fox.applyAnimation('Walk', (milliseconds / 1000) % duration);

    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target: screen, clear, camera, light});
    standard.draw(pass, [fox]);
    pass.end();
    frame.submit();
    requestAnimationFrame(render);
  };
  requestAnimationFrame(render);
};

void main();
```

More are in [demo/scenes](https://github.com/sueuegunn/gpusophila/tree/master/demo/scenes), one file for each feature.

## What you manage

| Object | How to get it | How to free it |
|---|---|---|
| `Gpu` | `await Gpu.request()` or `Gpu.create(device)` | `gpu.dispose()` frees everything below too |
| `CanvasTarget` | `gpu.createCanvasTarget(canvas)` | `target.dispose()` |
| `ShadowMap` | `gpu.createShadowMap({size})` | `shadowMap.dispose()` |
| `AmbientOcclusion` | `gpu.createAmbientOcclusion(screen)` | `occlusion.dispose()` |
| `Framebuffer` | `gpu.createFramebuffer({size, textures})` | `framebuffer.dispose()` |
| `StandardRenderer` | `new StandardRenderer(gpu)` | `standard.dispose()` |
| `ShaderRenderer` | `await ShaderRenderer.create(gpu, {...})` | `renderer.dispose()` |
| `StorageBuffer` | `gpu.createStorageBuffer({fields, count})` | `buffer.dispose()` |
| `ComputeShader` | `await ComputeShader.create(gpu, {...})` | Nothing to do |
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
| `target` | Where to draw: a canvas, or a framebuffer to change the picture with a [screen shader](#screen-shaders) | Required |
| `camera` | One for each pass. Its aspect ratio follows the viewport. | Required |
| `light` | The sun. `intensity: 0` turns it off, which makes things dark. | Required |
| `shadow` | See [Shadows](#shadows) | None |
| `occlusion` | See [Ambient occlusion](#ambient-occlusion) | None |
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

## Shadows

Draw the depth seen from the sun first, and give it to the passes that show shadows.

```ts
const shadow = gpu.createShadowMap({size: 2048}); // once

const shadowPass = frame.beginShadowPass({target: shadow, light, center: player.transform.position, radius: 30});
standard.draw(shadowPass, things);
shadowPass.end();

const pass = frame.beginPass({target: screen, camera, light, shadow, clear});
standard.draw(pass, [ground, ...things]);
pass.end();
```

- **Call `beginShadowPass()` before the passes that use it in the same frame.** Otherwise the shadows are those of the previous frame.
- Use the same light in both, and do not change its direction in between. A different direction throws an error.
- Shadows reach `radius` from `center`, measured across the light. Outside it, everything is lit. A pixel of the shadow map is `radius * 2 / size` long in the world, so keep the radius small for fine shadows.
- Shadows block only the light of the sun. `ambient` remains.
- `MASK` casts the shadow of what remains. `BLEND` casts no shadow, but receives them.
- Every renderer shares the shadow map, so things cast shadows on each other even if different renderers draw them.

## Ambient occlusion

Darkens the ambient light in corners and where things touch. Draw the depth seen from the camera first, and give the result to the pass.

```ts
const occlusion = gpu.createAmbientOcclusion(screen); // once. It follows the size of the canvas.

const depthPass = frame.beginDepthPass({target: occlusion, camera, radius: 0.5});
standard.draw(depthPass, things);
depthPass.end();

const pass = frame.beginPass({target: screen, camera, light, occlusion, clear});
standard.draw(pass, things);
pass.end();
```

- `radius` is how far things darken each other, in the world. Begin with about the size of the corners that should be dark. `strength` is 1 by default.
- **Draw the same solid things in both passes, with the same renderers and uniforms.** What is missing from the depth pass gets the darkness of what is behind it, and nothing reports it.
- Use the same camera in both, and do not move it in between. A different camera throws an error.
- It darkens only `ambient`, so it is hard to see if `ambient` is weak. The light of the sun does not change.
- It works with every renderer, as long as your shader gets its light from `gs_getLight()`, `gs_getAmbient()` or `gs_createOutput()`. `BLEND` is not darkened.
- It can not be used with a `viewport`.
- It costs drawing the things once more, and work for each pixel of the canvas.

See [demo/scenes/occlusion.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/occlusion.ts).

## glTF

`GltfLoader.load()` reads the default scene of a `.gltf` file: nodes, meshes, base colors and their textures, samplers, `doubleSided`, `alphaMode`, skins and animations. Morph targets, vertex colors and other textures are not supported yet. The console tells what was ignored.

## Animation

```ts
fox.applyAnimation('Walk', seconds % foxPack.getAnimationDuration('Walk'));
```

- The pose depends only on the name and the time. Nothing remains of the previous animation, and instances do not affect each other.
- **You manage the time.** It does not loop by itself: before the first keyframe and after the last one, the pose does not change. To change the speed, add up the time yourself instead of multiplying it, or the pose jumps.
- `foxPack.animationNames` lists the names. An unknown name throws an error. Animations without a name are `animation0` and so on, and a repeated name gets its index, such as `Walk#3`.
- Call it once for each instance in a frame, before `draw()`. Skip it for what is not visible.

`blendAnimation(name, seconds, weight)` moves the current pose toward another animation. Weight 0 keeps the current pose, and 1 is the other animation.

```ts
fox.applyAnimation('Walk', walkSeconds);
fox.blendAnimation('Run', runSeconds, 0.3); // 70% walk and 30% run
```

- To change smoothly from one animation to another, raise the weight from 0 to 1 over about 0.3 seconds. [demo/scenes/fox.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/fox.ts) also handles a change in the middle of another.
- To mix steps of different lengths, give both the same ratio of their durations, or the feet do not match. See [demo/scenes/blend.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/blend.ts).
- Each blend costs about as much as another `applyAnimation()`, so skip those whose weight is 0.

## Transparency

Within one `draw()`, materials whose `alphaMode` is `BLEND` are drawn after all others, in the order of your array. For the right picture:

1. Sort the instances that blend **from far to near**.
2. Call `draw()` for solid things first, if you call it more than once in a pass.

`MASK` cuts pixels out instead of blending, so its order does not matter.

## Custom shaders

`ShaderRenderer` draws the same instances as `StandardRenderer`, with your own WGSL for shapes and colors. Skins, shadows, transparency and `colorMode` keep working.

```ts
const water = await ShaderRenderer.create(gpu, {
  uniforms: {time: 'f32', waveHeight: 'f32', deepColor: 'color'},
  alphaMode: 'blend', // that of each material by default
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      let angle = vertex.position.x + gs_uniforms.time;
      moved.position.y += sin(angle) * gs_uniforms.waveHeight;
      moved.normal = normalize(vec3f(-cos(angle) * gs_uniforms.waveHeight, 1.0, 0.0));
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      output.color = vec4f(gs_uniforms.deepColor.rgb * gs_getLight(surface), 0.7);
      return output;
    }`,
});

water.draw(pass, [lake], {uniforms: {time, waveHeight: 0.3, deepColor}});
```

- Both `vertex` and `fragment` are optional. Without them, the result is that of `StandardRenderer`.
- **If you change the shape, change the normal too.** Otherwise it is lit as if it were still flat, and nothing reports it.
- **Draw it to the shadow map with the same uniforms**, so that the shadow moves with the shape.
- `alphaMode: 'add'` adds light to what is behind, such as for fire. The order does not change the picture, so there is no need to sort. Draw it after solid things. It casts no shadow.
- To cut pixels out, use `alphaMode: 'mask'` and return an alpha less than the cutoff, which is 0.5 if the material has none. `discard` in an opaque shader does not cut its shadow.
- Create a renderer once, not in every frame. To change a value, use `uniforms`: each `draw()` keeps those of its call.

| Type of a uniform | Give |
|---|---|
| `f32` | `number` |
| `vec2f`, `vec3f`, `vec4f`, `mat4x4f` | `Vector2`, `Vector3`, `Vector4`, `Matrix4` |
| `color` | `Color`. It is a `vec4f` in the shader, converted for the `colorMode` of the pass. |

These are all the names that you may use. They keep their meaning in later versions.

| Name | Meaning |
|---|---|
| `gs_uniforms.name` | Your uniforms |
| `gs_Vertex` | `position` and `normal` in the world, `uv`, `modelPosition`, which is the position in the model after its skin, and `copyIndex`, which is a `u32` from `drawCopies()` and 0 in `draw()` |
| `gs_Surface` | `position` and `normal` in the world, `uv`, `color`, which is the color of the material with its texture, and `copyIndex`. Also its place on the target: `depth` from 0 at near to 1 at far, `screenUv` from 0 to 1 from the top left, and `pixel`, which is a `vec2u` |
| `gs_read_name(uv)`, `gs_Texels_name` | Reads your [framebuffer](#framebuffers), and the type of what it returns |
| `gs_Texels` | What `write()` returns |
| `name[index]`, `gs_Item_name` | Your storage buffer, and the type of its items |
| `gs_sample_name(uv)` | The same as `gs_read_name(uv)`, but blends the 4 nearest pixels. Only for framebuffers without 32-bit floats. |
| `gs_Pixel` | In a [screen shader](#screen-shaders): `uv` from 0 to 1 from the top left, `pixel`, which is a `vec2u`, and `size`, which is a `vec2f` of the pixels of the target |
| `gs_createColor(color)` | In a screen shader: a `gs_Output` of a `vec3f` |
| `gs_Output` | `color`, with its alpha |
| `gs_createOutput(surface)` | What `StandardRenderer` would draw. Change only what you need. |
| `gs_getLight(surface)` | All light that reaches the surface, with shadows. **Use this unless you need only a part of it**, because lights added to the library later will be included. |
| `gs_getSunlight(surface)`, `gs_getAmbient()` | Each part of the light |
| `gs_getViewDirection(position)` | Direction from a position in the world to the camera, with a length of 1. In a shadow pass, to the sun. |

`create()` throws at mistakes in WGSL, with the line in your code. It also throws at what would break in later versions: `@group` and `@binding`, `override`, `gs_Output(...)` instead of `gs_createOutput(surface)` or `gs_createColor(color)`, and your own names that begin with `gs_`.

See [demo/scenes/water.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/water.ts) and [demo/scenes/grass.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/grass.ts).

## Framebuffers

A `Framebuffer` is a set of textures that your shaders write and later passes read. What the numbers mean is up to you.

```ts
// one declaration for the framebuffer and every shader that uses it
const Scene = {depth: 'r32float', priority: 'r8unorm'} as const;
const scene = gpu.createFramebuffer({size: screen, textures: Scene}); // or size: {width, height}

// writes: give it a target, and write() instead of shade()
const record = await ShaderRenderer.create(gpu, {
  uniforms: {priority: 'f32'},
  target: Scene,
  fragment: `
    fn write(surface: gs_Surface) -> gs_Texels {
      var texels: gs_Texels;
      texels.depth = surface.depth;
      texels.priority = gs_uniforms.priority / 255.0;
      return texels;
    }`,
});

// reads
const ghost = await ShaderRenderer.create(gpu, {
  uniforms: {priority: 'f32'},
  textures: {scene: Scene},
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      let front = gs_read_scene(surface.screenUv);
      let isHidden = front.depth < surface.depth;
      if (isHidden && (gs_uniforms.priority <= round(front.priority * 255.0) || (surface.pixel.x + surface.pixel.y) % 2u == 0u)) {
        discard;
      }
      return gs_createOutput(surface);
    }`,
});

// in each frame
const scenePass = frame.beginFramebufferPass({target: scene, camera, clear: {depth: 1, priority: 0}});
record.draw(scenePass, [pillar], {uniforms: {priority: 100}});
scenePass.end();

const pass = frame.beginPass({target: screen, camera, light, clear});
standard.draw(pass, [pillar]);
pass.end();

// The depth is reset in each pass, so only the shader decides what the pillar hides.
const ghostPass = frame.beginPass({target: screen, camera, light});
ghost.draw(ghostPass, [fox], {uniforms: {priority: 200}, textures: {scene}});
ghostPass.end();
```

Here a fox behind the pillar is seen through it as a mesh of pixels, because its priority is higher. [demo/scenes/seeThrough.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/seeThrough.ts) compares it with a box of a lower priority.

| Format | Type in the shader and in `clear` |
|---|---|
| `r8unorm` (0 to 1, in 256 steps), `r16float`, `r32float` | `f32`, `number` |
| `rg8unorm`, `rg16float`, `rg32float` | `vec2f`, `Vector2` |
| `rgba8unorm`, `rgba16float`, `rgba32float` | `vec4f`, `Vector4` |

- **Write everything that should hide others.** What was not written does not exist for the shaders that read, and nothing reports it.
- **Round numbers of 8 bits before comparing them**, as above. 100 / 255 does not come back as exactly the same number, so equal numbers may differ.
- `clear` needs a value for every texture. Without `clear`, the pass draws over the previous picture, which is gone when the size changes.
- Only the nearest thing of each pixel remains, as on the screen. `BLEND` is not drawn.
- `gs_read_name(uv)` returns the pixel at that place without blending it with its neighbors.
- A framebuffer can not be read while a pass draws to it. To use the previous picture, keep two and swap them.
- With `size: screen`, it follows the size of the canvas. The pass always covers the whole framebuffer, so if the pass that reads has a `viewport`, `screenUv` is still that of the whole canvas.
- Textures have one sample for each pixel, so the edges of what depends on them are not smoothed by MSAA. `samples: 4` turns it on, but it blends the numbers at the edges, so use it only for colors. 32-bit floats can not have it.
- `scale` makes each side smaller than the canvas of `size`, such as `scale: 0.5`.

## Screen shaders

A `ScreenShader` decides every pixel of a canvas or a framebuffer with your own WGSL. Use it to change a whole picture, such as for bloom, fog or color grading. It needs no camera, no light and no models.

To read the picture of a scene, draw it to a framebuffer whose only texture is `rgba16float`. `beginPass()` takes it as `target`, and every renderer, shadows and ambient occlusion work as on a canvas.

```ts
const Light = {color: 'rgba16float'} as const;
const scene = gpu.createFramebuffer({size: screen, textures: Light, samples: 4});

const grade = await ScreenShader.create(gpu, {
  uniforms: {exposure: 'f32'},
  textures: {scene: Light},
  fragment: `
    fn shade(pixel: gs_Pixel) -> gs_Output {
      let color = gs_read_scene(pixel.uv).color.rgb * gs_uniforms.exposure;
      return gs_createColor(color / (color + 1.0)); // brings bright colors under 1
    }`,
});

// in each frame
const pass = frame.beginPass({target: scene, camera, light, clear});
standard.draw(pass, instances);
pass.end();
frame.runScreen(grade, {target: screen, uniforms: {exposure: 1.5}, textures: {scene}});
```

- **Colors are linear, and may be brighter than 1** until they reach the canvas, which cuts them at 1. So a shader can find what shines.
- **Call `frame.runScreen()` between passes.** It replaces every pixel of the target. A later `beginPass()` of the same target without `clear` is drawn over it, such as for a user interface.
- To write to a framebuffer, give `target` to `create()` and use `fn write(pixel: gs_Pixel) -> gs_Texels`, as in [Framebuffers](#framebuffers).
- A shader can not read what it writes to. To repeat a blur, use two framebuffers in turn.
- **Blur in small framebuffers** with `scale`, and enlarge the result with `gs_sample_name(uv)`, which blends neighbors. `gs_read_name(uv)` would show large squares.
- **If the scene is in a framebuffer, create the canvas with `samples: 1`**, because the edges are already smoothed in the framebuffer. MSAA takes 4 times the memory of each texture.
- A framebuffer keeps only linear colors, so `colorMode` of its passes must be `linear`. With `occlusion`, `scale` must be 1.
- On some GPUs, edges smoothed by MSAA are a little brighter in a framebuffer than on a canvas, because the GPU averages the samples of a canvas in sRGB.

[demo/scenes/bloom.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/bloom.ts) is a complete bloom that you can copy.

## Compute shaders and storage buffers

A `StorageBuffer` keeps items in the memory of the GPU. A `ComputeShader` changes them, and a `ShaderRenderer` draws them. Nothing is sent from the CPU in each frame but the uniforms, so there may be many thousands.

```ts
// one declaration for the buffer and every shader that uses it
const Spark = {position: 'vec3f', phase: 'f32', velocity: 'vec3f'} as const;

const sparks = gpu.createStorageBuffer({
  fields: Spark,
  count: 10000,
  init: () => ({position: randomPosition(), phase: Math.random(), velocity: Vector3.zero()}), // all 0 without this
});

const move = await ComputeShader.create(gpu, {
  uniforms: {deltaTime: 'f32'},
  buffers: {sparks: {fields: Spark, access: 'write'}}, // 'write' can also read
  code: `
    fn compute(index: u32) {
      sparks[index].position += sparks[index].velocity * gs_uniforms.deltaTime;
    }`,
});

const glow = await ShaderRenderer.create(gpu, {
  buffers: {sparks: {fields: Spark, access: 'read'}},
  alphaMode: 'add',
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      moved.position += sparks[vertex.copyIndex].position;
      return moved;
    }`,
});

// in each frame
frame.compute(move, {count: 10000, uniforms: {deltaTime}, buffers: {sparks}});
const pass = frame.beginPass({target: screen, camera, light, clear});
glow.drawCopies(pass, particle, {count: 10000, buffers: {sparks}});
pass.end();
```

- **Call `frame.compute()` between passes**, before those that use the results. It sees what earlier calls in the frame wrote.
- **The indexes run at the same time, in no order.** Change only `name[index]`. If an item needs its neighbors, as in a flock, read from one buffer, write to another, and swap the two in the next frame. Nothing reports it if you read what others are writing.
- **Limit `deltaTime`**, such as to 0.05 seconds. Otherwise everything jumps when a hidden tab returns.
- The results can not be read from the CPU.
- `count` may be less than the number of items, and then the rest do not change. It can not be more than the items of the largest buffer.
- `drawCopies()` draws one instance `count` times by one draw call for each primitive. All copies are at the place of the instance until `moveVertex()` moves them. They are drawn in the order of `copyIndex`, so `blend` looks wrong if they overlap. Use `add` or solid shapes.
- Types of fields are those of [uniforms](#custom-shaders) without `color`.
- A renderer can use 6 buffers and a compute shader 8, or more if your device was requested with higher limits.

See [demo/scenes/fireflies.ts](https://github.com/sueuegunn/gpusophila/blob/master/demo/scenes/fireflies.ts).

## Rules for speed

Breaking these is not an error. It is only slower.

1. **Put instances of the same pack side by side, in one `draw()`.** Consecutive instances of a pack take one draw call for each primitive, even if their positions and poses differ. `[fox, fox, tree, tree]` is better than `[fox, tree, fox, tree]`. The library never reorders them, because the order is yours.
2. **Create packs once, and instances from them.** GPU resources are made once for each pack, not for each instance.
3. **Put nearer solid things first** if they hide many others. The GPU skips the hidden pixels.
4. **Skip what the camera can not see.** The library draws everything you pass.
5. **Draw to a shadow map only what casts shadows, and only when something moves.** The ground rarely needs to be there. The picture remains, so skip `beginShadowPass()` in frames where nothing in it moved, and keep passing `shadow`.
6. **Use few passes.** Each pass has a fixed cost, and its instances are sent to the GPU again.
7. **Limit the pixels on high-resolution screens** with `createCanvasTarget(canvas, {maxPixelRatio: 2})`, or turn MSAA off with `samples: 1`.

The first `draw()` of a new combination of renderer and target compiles a shader, and that of a new pack sends its data and textures to the GPU, so those frames may take longer.

## Settings of quality

Players often want to choose these. All of them can change at any time, and the library has no presets, because what to give up depends on the game.

| Setting | What it changes | Default |
|---|---|---|
| `screen.samples` | MSAA, which smooths the edges of shapes: 1 (off) or 4. WebGPU has no others. | 4 |
| `samples` of `createFramebuffer()` | The same for what is drawn to a framebuffer. To change it, create another one. | 1 |
| `screen.maxPixelRatio` | Resolution. Less than 1 makes the picture coarse and fast. | No limit |
| `gpu.maxAnisotropy` | Sharpness of textures seen from the side, such as the ground: 1 (off) to 16. Textures with a `NEAREST` filter ignore it. | 1 |
| `shadowSamples` of `beginPass()` | Softness of the edges of shadows: 1, 9 or 25 | 9 |
| `size` of `createShadowMap()` and `radius` of `beginShadowPass()` | Fineness of shadows. To change the size, create another shadow map and dispose of the old one between frames. | 2048 |

- `samples` and `maxPixelRatio` apply from the first pass of the next frame, even if you change them between passes.
- The first frame after `samples` changes may take longer, because its shaders are compiled again.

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
