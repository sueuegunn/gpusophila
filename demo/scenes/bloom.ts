import {Vector2} from 'mathue';
import {ScreenShader, type CanvasTarget, type Frame, type Framebuffer, type Gpu} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {createNight} from './fireflies.ts';

/** Each side of the blurred pictures is this ratio of the screen. Small ones are fast, and blur widely. */
const SCALE = 0.25;

/** Used by every framebuffer and shader here. Its colors may be brighter than 1. */
const Light = {color: 'rgba16float'} as const;

type Picture = Framebuffer<typeof Light>;

/** Takes out only what is brighter than the threshold */
const createPick = (gpu: Gpu) => ScreenShader.create(gpu, {
  uniforms: {threshold: 'f32'},
  textures: {scene: Light},
  target: Light,
  fragment: `
    fn write(pixel: gs_Pixel) -> gs_Texels {
      // 4 reads that blend 4 pixels each, which cover all 16 pixels, so that small things do not flicker
      var color = vec3f(0.0);
      for (var i = 0u; i < 4u; i++) {
        let corner = vec2f(f32(i & 1u), f32(i >> 1u)) - 0.5;
        color += gs_sample_scene(pixel.uv + corner * 0.5 / pixel.size).color.rgb / 4.0;
      }
      let brightness = max(color.r, max(color.g, color.b));
      var texels: gs_Texels;
      texels.color = vec4f(color * max(brightness - gs_uniforms.threshold, 0.0) / max(brightness, 0.0001), 1.0);
      return texels;
    }`,
});

/** Blurs in one direction, because two directions in turn are much faster than both at once */
const createBlur = (gpu: Gpu) => ScreenShader.create(gpu, {
  uniforms: {step: 'vec2f'},
  textures: {source: Light},
  target: Light,
  fragment: `
    fn write(pixel: gs_Pixel) -> gs_Texels {
      var sum = vec3f(0.0);
      var total = 0.0;
      for (var i = -6.0; i <= 6.0; i += 1.0) {
        let weight = exp(-i * i / 12.0);
        sum += gs_sample_source(pixel.uv + gs_uniforms.step * i / pixel.size).color.rgb * weight;
        total += weight;
      }
      var texels: gs_Texels;
      texels.color = vec4f(sum / total, 1.0);
      return texels;
    }`,
});

/** Adds the blurred light to the picture */
const createCombine = (gpu: Gpu) => ScreenShader.create(gpu, {
  uniforms: {strength: 'f32'},
  textures: {scene: Light, glow: Light},
  fragment: `
    fn shade(pixel: gs_Pixel) -> gs_Output {
      let light = gs_sample_glow(pixel.uv).color.rgb * gs_uniforms.strength;
      return gs_createColor(gs_read_scene(pixel.uv).color.rgb + light);
    }`,
});

const createPictures = (gpu: Gpu, screen: CanvasTarget) => {
  const createSmall = (): Picture => gpu.createFramebuffer({size: screen, textures: Light, scale: SCALE});
  return {
    // only here are the edges of shapes, so MSAA is not needed on the screen
    scene: gpu.createFramebuffer({size: screen, textures: Light, samples: 4}),
    glow: createSmall(),
    other: createSmall(),
  };
};

type Pictures = ReturnType<typeof createPictures>;

const loadShaders = async (gpu: Gpu) => {
  const [pick, blur, combine] = await Promise.all([createPick(gpu), createBlur(gpu), createCombine(gpu)]);
  return {pick, blur, combine};
};

type Shaders = Awaited<ReturnType<typeof loadShaders>>;

const drawGlow = (frame: Frame, {pick, blur}: Shaders, {scene, glow, other}: Pictures, threshold: number, spread: number): void => {
  frame.runScreen(pick, {target: glow, uniforms: {threshold}, textures: {scene}});
  // the second time is wider, which hides the steps between the reads
  for (const length of [spread / 2, spread]) {
    frame.runScreen(blur, {target: other, uniforms: {step: new Vector2(length, 0)}, textures: {source: glow}});
    frame.runScreen(blur, {target: glow, uniforms: {step: new Vector2(0, length)}, textures: {source: other}});
  }
};

const bloomDemo: Demo = {
  id: 'bloom',
  title: 'ブルーム',
  description: '場面をフレームバッファーに描き、明るい所だけを取り出してぼかし、元の絵に足します。「強さ」を 0 にすると元の絵です。',
  create: async (context) => {
    const {gpu, screen, controls} = context;
    const night = await createNight(context, 500);
    if (!night) {
      return null;
    }
    const shaders = await loadShaders(gpu);
    const getBrightness = controls.addSlider({label: 'ホタルの明るさ', min: 1, max: 10, step: 0.5, value: 4});
    const getThreshold = controls.addSlider({label: 'しきい値', min: 0, max: 3, step: 0.05, value: 1});
    const getStrength = controls.addSlider({label: '強さ', min: 0, max: 5, step: 0.1, value: 2});
    const getSpread = controls.addSlider({label: '広がり', min: 0.5, max: 3, step: 0.1, value: 1.5});
    let pictures: Pictures | undefined;

    return {
      packs: night.packs,
      dispose: () => {
        night.dispose();
        Object.values(pictures ?? {}).forEach((picture) => picture.dispose());
        screen.samples = 4;
      },
      draw: (frame, time) => {
        screen.samples = 1;
        pictures ??= createPictures(gpu, screen);
        const {scene, glow} = pictures;
        night.draw(frame, time, scene, getBrightness());
        drawGlow(frame, shaders, pictures, getThreshold(), getSpread());
        frame.runScreen(shaders.combine, {target: screen, uniforms: {strength: getStrength()}, textures: {scene, glow}});
      },
    };
  },
};

export {bloomDemo};
