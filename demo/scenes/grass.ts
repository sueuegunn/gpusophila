import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, ShaderRenderer, type AssetPack, type Gpu} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera, loadFox} from './common.ts';
import {loadMesh} from './mesh.ts';

const PATCH_SIZE = 100;
const BLADES = 500;
const PATCHES = 9;
const CENTER = Vector3.zero();

/** Blades of grass at random places of a square, each of which is two triangles and a tip */
const createBlades = (): number[] => Array.from({length: BLADES}).flatMap(() => {
  const [x, z] = [(Math.random() - 0.5) * PATCH_SIZE, (Math.random() - 0.5) * PATCH_SIZE];
  const angle = Math.random() * Math.PI;
  const height = 12 + Math.random() * 14;
  const corner = (side: number, y: number): number[] => [x + Math.cos(angle) * side, y * height, z + Math.sin(angle) * side];
  const [a, b, c, d] = [corner(-1.2, 0), corner(1.2, 0), corner(-0.8, 0.5), corner(0.8, 0.5)];
  return [...a, ...b, ...c, ...c, ...b, ...d, ...c, ...d, ...corner(0, 1)];
});

const createGrass = (gpu: Gpu) => ShaderRenderer.create(gpu, {
  uniforms: {time: 'f32', wind: 'f32', rootColor: 'color', tipColor: 'color'},
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      let height = vertex.modelPosition.y;
      let gust = sin(gs_uniforms.time * 2.0 + vertex.position.x * 0.02 + vertex.position.z * 0.01) * 0.5 + 0.5;
      // the root stays, and the tip moves the most
      moved.position.x += height * height * 0.02 * gust * gs_uniforms.wind;
      // tells the fragment shader how high this is
      moved.uv = vec2f(0.0, height / 26.0);
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      // lit like the ground, or each blade would have another brightness
      var ground = surface;
      ground.normal = vec3f(0.0, 1.0, 0.0);
      var output = gs_createOutput(surface);
      let color = mix(gs_uniforms.rootColor.rgb, gs_uniforms.tipColor.rgb, surface.uv.y);
      output.color = vec4f(color * gs_getLight(ground), 1.0);
      return output;
    }`,
});

const createField = (pack: AssetPack) => Array.from({length: PATCHES * PATCHES}, (_, i) => {
  const patch = pack.instantiate();
  patch.transform.position.set((i % PATCHES - 4) * PATCH_SIZE, 0, (Math.floor(i / PATCHES) - 6) * PATCH_SIZE);
  return patch;
});

const grassDemo: Demo = {
  id: 'grass',
  title: '独自シェーダー: 揺れる草',
  description: '草は頂点シェーダーで揺れ、影も一緒に揺れます。キツネとも影を落とし合います。',
  create: async ({gpu, screen, standard, controls}) => {
    const [bladesPack, foxPack] = await Promise.all([loadMesh({positions: createBlades(), color: [1, 1, 1, 1]}), loadFox()]);
    if (!bladesPack || !foxPack) {
      return null;
    }
    const grass = await createGrass(gpu);
    const field = createField(bladesPack);
    const groundPack = BoxFactory.create({size: new Vector3(900, 10, 900), color: Color.fromHex('#3f6212')});
    const ground = groundPack.instantiate();
    ground.transform.position.set(0, -5, -200);
    const fox = foxPack.instantiate();
    fox.transform.rotation.setAxisAndAngle(new Vector3(0, 1, 0), 0.9);
    const duration = foxPack.getAnimationDuration('Survey');
    const camera = createCamera(new Vector3(0, 110, 260), new Vector3(0, 30, 0));
    const light = new DirectionalLight({direction: new Vector3(1, -1.2, -0.4), color: Color.linear(1, 1, 1)});
    const [rootColor, tipColor] = [Color.fromHex('#3f6212'), Color.fromHex('#a3e635')];
    const getWind = controls.addSlider({label: '風', min: 0, max: 2, step: 0.1, value: 1});
    let shadow: ReturnType<Gpu['createShadowMap']> | undefined;

    return {
      packs: [bladesPack, foxPack, groundPack],
      dispose: () => {
        grass.dispose();
        shadow?.dispose();
      },
      draw: (frame, time) => {
        fox.applyAnimation('Survey', time % duration);
        const uniforms = {time, wind: getWind(), rootColor, tipColor};

        shadow ??= gpu.createShadowMap({size: 4096});
        const shadowPass = frame.beginShadowPass({target: shadow, light, center: CENTER, radius: 300});
        standard.draw(shadowPass, [fox]);
        grass.draw(shadowPass, field, {uniforms});
        shadowPass.end();

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, shadow, ambient: AMBIENT});
        standard.draw(pass, [fox, ground]);
        grass.draw(pass, field, {uniforms});
        pass.end();
      },
    };
  },
};

export {createBlades, createField, createGrass, grassDemo};
