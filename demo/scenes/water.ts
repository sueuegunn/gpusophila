import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, ShaderRenderer, type Gpu} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {AMBIENT, BACKGROUND, createCamera} from './common.ts';
import {loadMesh} from './mesh.ts';

const SIZE = 1000;
const CELLS = 80;
const CENTER = Vector3.zero();

/** A flat square divided into cells, so that the shader can bend it */
const createGrid = (): number[] => {
  const positions: number[] = [];
  const at = (index: number): number => (index / CELLS - 0.5) * SIZE;
  for (let i = 0; i < CELLS * CELLS; i++) {
    const [column, row] = [i % CELLS, Math.floor(i / CELLS)];
    const [x0, x1, z0, z1] = [at(column), at(column + 1), at(row), at(row + 1)];
    positions.push(x0, 0, z0, x0, 0, z1, x1, 0, z0, x1, 0, z0, x0, 0, z1, x1, 0, z1);
  }
  return positions;
};

const createWater = (gpu: Gpu) => ShaderRenderer.create(gpu, {
  uniforms: {time: 'f32', height: 'f32', toSun: 'vec3f', deepColor: 'color', skyColor: 'color'},
  alphaMode: 'blend',
  vertex: `
    // adds a wave to the height, and to how steep it is toward x and z
    fn addWave(sum: vec3f, place: vec2f, direction: vec2f, speed: f32, size: f32) -> vec3f {
      let angle = dot(place, direction) + gs_uniforms.time * speed;
      let height = gs_uniforms.height * size;
      return sum + vec3f(sin(angle) * height, cos(angle) * height * direction);
    }

    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      let place = vertex.position.xz;
      var wave = addWave(vec3f(0.0), place, vec2f(0.03, 0.01), 1.3, 0.5);
      wave = addWave(wave, place, vec2f(-0.02, 0.04), 1.7, 0.3);
      wave = addWave(wave, place, vec2f(0.05, 0.06), 2.3, 0.2);
      moved.position.y += wave.x;
      moved.normal = normalize(vec3f(-wave.y, 1.0, -wave.z));
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      let view = gs_getViewDirection(surface.position);
      // water reflects more of the sky when it is seen from the side
      let fresnel = pow(1.0 - max(dot(view, surface.normal), 0.0), 3.0);
      let shine = pow(max(dot(normalize(view + gs_uniforms.toSun), surface.normal), 0.0), 120.0);

      var output = gs_createOutput(surface);
      let water = mix(gs_uniforms.deepColor.rgb * gs_getLight(surface), gs_uniforms.skyColor.rgb, fresnel);
      output.color = vec4f(water + gs_getSunlight(surface) * shine, mix(0.7, 1.0, fresnel));
      return output;
    }`,
});

const createBoxes = () => {
  const floorPack = BoxFactory.create({size: new Vector3(SIZE, 10, SIZE), color: Color.fromHex('#e7d3a8')});
  const pillarPack = BoxFactory.create({size: new Vector3(50, 200, 50), color: Color.fromHex('#f97316')});
  const floor = floorPack.instantiate();
  floor.transform.position.set(0, -60, 0);
  const pillars = [[-120, -40], [90, -130], [150, 70]].map(([x, z]) => {
    const pillar = pillarPack.instantiate();
    pillar.transform.position.set(x, 30, z);
    return pillar;
  });
  return {packs: [floorPack, pillarPack], floor, pillars};
};

const waterDemo: Demo = {
  id: 'water',
  title: '独自シェーダー: 水面',
  description: '波の形と色だけを WGSL で書いています。影と半透明はライブラリが扱います。',
  create: async ({gpu, screen, standard, controls}) => {
    const waterPack = await loadMesh({positions: createGrid(), color: [1, 1, 1, 1]});
    if (!waterPack) {
      return null;
    }
    const water = await createWater(gpu);
    const surface = waterPack.instantiate();
    const {packs, floor, pillars} = createBoxes();
    const camera = createCamera(new Vector3(0, 170, 430), new Vector3(0, 0, 0));
    const light = new DirectionalLight({direction: new Vector3(0.5, -0.8, 0.9), color: Color.linear(1, 1, 1)});
    const toSun = light.direction.clone().multiplyScalar(-1).normalize();
    const [deepColor, skyColor] = [Color.fromHex('#0e7490'), Color.fromHex('#e0f2fe')];
    const getHeight = controls.addSlider({label: '波の高さ', min: 0, max: 20, step: 1, value: 8});
    let shadow: ReturnType<Gpu['createShadowMap']> | undefined;

    return {
      packs: [...packs, waterPack],
      dispose: () => {
        water.dispose();
        shadow?.dispose();
      },
      draw: (frame, time) => {
        shadow ??= gpu.createShadowMap();
        const shadowPass = frame.beginShadowPass({target: shadow, light, center: CENTER, radius: 500});
        standard.draw(shadowPass, pillars);
        shadowPass.end();

        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light, shadow, ambient: AMBIENT});
        standard.draw(pass, [floor, ...pillars]);
        water.draw(pass, [surface], {uniforms: {time, height: getHeight(), toSun, deepColor, skyColor}});
        pass.end();
      },
    };
  },
};

export {waterDemo};
