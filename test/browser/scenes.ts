// Runs in Chrome by `bun run check:browser`. Draws each scene, and sends the colors of its pixels to the script.
import {Matrix4, Vector2, Vector3, Vector4} from 'mathue';
import {
  BoxFactory, Color, ComputeShader, DirectionalLight, GltfLoader, Gpu, PerspectiveCamera, ScreenShader, ShaderRenderer, StandardRenderer, Transform,
  type Camera, type CanvasTarget, type ColorMode, type ModelInstance, type Pass, type PassOptions, type Viewport,
} from '../../src/index.ts';
import {AssetPack, type AssetImage, type AssetMaterial, type AssetSampler} from '../../src/asset/AssetPack.ts';
import {toFloatBuffer, toIndices} from '../../src/asset/buffers.ts';
import {PlaneRenderer} from './PlaneRenderer.ts';
import {COMPARE, GHOST, HALVES, LIGHTS, MARKS, MOVE, Mark, PLACE, Picture, READ, RECORD, SHOW, Scene, STRIPED, TINTED, VIEW_DIRECTION} from './customShaders.ts';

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
const copyPicture = ({canvas}: CanvasTarget): CanvasRenderingContext2D => {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext('2d', {willReadFrequently: true})!;
  context.drawImage(canvas, 0, 0);
  return context;
};

/** Must be called in the same task as `frame.submit()` */
const readColors = (target: CanvasTarget, points: readonly Point[]): string[] => {
  const context = copyPicture(target);
  const {width, height} = context.canvas;
  return points.map(([x, y]) => {
    const {data} = context.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1);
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

const SAMPLER: AssetSampler = {
  wrapU: 'clamp-to-edge', wrapV: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'linear', mipmapFilter: 'linear',
};

const createImage = async (width: number, height: number, draw: (context: CanvasRenderingContext2D) => void): Promise<AssetImage> => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  return {source: await createImageBitmap(canvas, {premultiplyAlpha: 'none'})};
};

/** A square that fills the height of the view of `front`, facing the camera */
const createSquare = (material: Partial<AssetMaterial>): AssetPack => {
  const half = 5 * Math.tan(Math.PI / 8);
  const primitive = {
    positions: toFloatBuffer([-half, -half, 0, half, -half, 0, half, half, 0, -half, half, 0]),
    normals: toFloatBuffer([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: toFloatBuffer([0, 1, 1, 1, 1, 0, 0, 0]),
    skinning: null,
    indices: toIndices([0, 1, 2, 0, 2, 3], 4),
    material: {baseColor: WHITE, baseColorTexture: null, alphaMode: 'opaque', alphaCutoff: 0.5, doubleSided: false, ...material},
  } as const;
  return new AssetPack([{transform: new Transform(), mesh: {primitives: [primitive]}, children: []}]);
};

const checkTexture = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const corners = await createImage(2, 2, (context) => {
    ['#ff0000', '#00ff00', '#0000ff', '#808080'].forEach((color, i) => {
      context.fillStyle = color;
      context.fillRect(i % 2, Math.floor(i / 2), 1, 1);
    });
  });
  const stripes = await createImage(1024, 1024, (context) => {
    context.fillRect(0, 0, 1024, 1024);
    context.fillStyle = '#ffffff';
    for (let x = 0; x < 1024; x += 2) {
      context.fillRect(x, 0, 1, 1024);
    }
  });
  const read = (pack: AssetPack, points: Point[], colorMode: ColorMode): string[] => {
    const target = createTarget(gpu, 1);
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera: front, light: noSun, ambient: WHITE, clear: BLACK, colorMode});
    standard.draw(pass, [pack.instantiate()]);
    pass.end();
    frame.submit();
    return readColors(target, points);
  };
  const cornersPack = createSquare({baseColorTexture: {image: corners, sampler: SAMPLER}});
  for (const colorMode of ['linear', 'srgbBlend', 'srgb'] as const) {
    checks.push({
      name: `a texture is the right way up, with its own colors (${colorMode})`,
      actual: read(cornersPack, [[0.3, 0.2], [0.7, 0.2], [0.3, 0.8], [0.7, 0.8]], colorMode),
      expected: ['#ff0000', '#00ff00', '#0000ff', '#808080'],
    });
  }
  checks.push({
    name: 'mipmaps average the amount of light',
    actual: read(createSquare({baseColorTexture: {image: stripes, sampler: SAMPLER}}), [[0.5, 0.5], [0.4, 0.3]], 'linear'),
    expected: ['#bcbcbc', '#bcbcbc'],
  });
};

/** Draws the same canvas while its settings change */
const checkSettings = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const target = createTarget(gpu, 4);
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  box.transform.rotation.rotateZ(0.3);
  const row = Array.from({length: 600}, (_, i): Point => [(i + 0.5) / 600, 0.5]);
  const countGrays = (samples: 1 | 4, maxPixelRatio = Infinity): [number, boolean] => {
    target.samples = samples;
    target.maxPixelRatio = maxPixelRatio;
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera: front, light: noSun, ambient: WHITE, clear: BLACK});
    standard.draw(pass, [box]);
    pass.end();
    frame.submit();
    const points = row.flatMap(([x]) => [0.4, 0.45, 0.5, 0.55].map((y): Point => [x, y]));
    const grays = readColors(target, points).filter((color) => color !== '#000000' && color !== '#ffffff').length;
    return [target.canvas.width, grays > 0];
  };
  checks.push({
    name: 'MSAA and the resolution of a canvas can change',
    actual: [countGrays(4), countGrays(1), countGrays(4, 1), countGrays(1, 0.5), countGrays(4)],
    expected: [[600, true], [600, false], [300, true], [150, false], [600, true]],
  });

  // stripes that go away from the camera, on a ground that is seen from the side
  const image = await createImage(1024, 1024, (context) => {
    context.fillRect(0, 0, 1024, 1024);
    context.fillStyle = '#ffffff';
    for (let x = 0; x < 1024; x += 16) {
      context.fillRect(x, 0, 8, 1024);
    }
  });
  const sampler = {...SAMPLER, magFilter: 'linear'} as const;
  const ground = createSquare({baseColorTexture: {image, sampler}}).instantiate();
  ground.transform.rotation.rotateX(-Math.PI / 2);
  ground.transform.scale.set(4, 4, 1);
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 0.5, 5), target: new Vector3(0, 0, 0), up: new Vector3(0, 1, 0),
    verticalFov: Math.PI / 4, near: 0.1, far: 200,
  });
  // the far end of the ground, near the horizon
  const contrasts = [1, 16].map((maxAnisotropy) => {
    gpu.maxAnisotropy = maxAnisotropy;
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera, light: noSun, ambient: WHITE, clear: BLACK});
    standard.draw(pass, [ground]);
    pass.end();
    frame.submit();
    const levels = readColors(target, row.slice(200, 400).map(([x]): Point => [x, 0.43])).map((color) => parseInt(color.slice(1, 3), 16));
    return Math.max(...levels) - Math.min(...levels);
  });
  gpu.maxAnisotropy = 1;
  checks.push({name: `anisotropy keeps stripes sharp (${contrasts})`, actual: contrasts[1] > contrasts[0] + 50, expected: true});
};

const checkAlpha = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  // the left half is almost transparent, and the right half is opaque
  const image = await createImage(2, 1, (context) => {
    context.fillStyle = 'rgba(255, 255, 255, 0.2)';
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = '#ffffff';
    context.fillRect(1, 0, 1, 1);
  });
  // 0.6 does not fall on the border of rounding, unlike 0.5
  const sheer = Color.linear(1, 1, 1, 0.6);
  const read = (material: Partial<AssetMaterial>, colorMode: ColorMode = 'linear', turnsBack = false): string[] => {
    const target = createTarget(gpu, 4);
    const square = createSquare(material).instantiate();
    if (turnsBack) {
      square.transform.rotation.rotateY(Math.PI);
    }
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera: front, light: sun, ambient: BLACK, clear: BLACK, colorMode});
    standard.draw(pass, [square]);
    pass.end();
    frame.submit();
    return readColors(target, [[0.3, 0.5], [0.7, 0.5]]);
  };
  const baseColorTexture = {image, sampler: SAMPLER};
  checks.push(
    {name: 'opaque ignores alpha', actual: read({baseColorTexture}), expected: ['#ffffff', '#ffffff']},
    {name: 'mask cuts out', actual: read({baseColorTexture, alphaMode: 'mask'}), expected: ['#000000', '#ffffff']},
    {name: 'blend in linear', actual: read({baseColor: sheer, alphaMode: 'blend'}), expected: ['#cbcbcb', '#cbcbcb']},
    {name: 'blend in sRGB is like CSS', actual: read({baseColor: sheer, alphaMode: 'blend'}, 'srgbBlend'), expected: ['#999999', '#999999']},
    {name: 'the back is not drawn', actual: read({}, 'linear', true), expected: ['#000000', '#000000']},
    {name: 'the back of a double-sided material is lit', actual: read({doubleSided: true}, 'linear', true), expected: ['#ffffff', '#ffffff']},
  );
};

/** Two squares at the same place, which two joints make smaller and move to the left and to the right */
const checkSkin = (gpu: Gpu, standard: StandardRenderer): void => {
  const mesh = {primitives: [0, 1].map((joint) => {
    const [primitive] = createSquare({baseColor: hex(joint === 0 ? '#ff0000' : '#00ff00')}).primitives;
    return {...primitive, skinning: {
      joints: toFloatBuffer(Array.from({length: 16}, (_, i) => i % 4 === 0 ? joint : 0)),
      weights: toFloatBuffer(Array.from({length: 16}, (_, i) => i % 4 === 0 ? 1 : 0)),
      jointCount: 2,
    }};
  })};
  const half = new Vector3(0.5, 0.5, 0.5);
  const joints = [-1, 1].map((x) => ({transform: new Transform(new Vector3(x, 0, 0), undefined, half), children: []}));
  const skin = {joints, inverseBindMatrices: joints.map(() => Matrix4.identity())};
  // the node of a mesh that has a skin must not move it
  const node = {transform: new Transform(new Vector3(50, 0, 0)), mesh, skin, children: []};
  const pack = new AssetPack([node, ...joints]);
  // another instance first, so that the bones do not start at 0
  const instances = [pack.instantiate(), pack.instantiate()];
  instances[0].transform.position.set(0, 100, 0);

  const target = createTarget(gpu, 4);
  const frame = gpu.beginFrame();
  const pass = frame.beginPass({target, camera: front, light: sun, ambient: BLACK, clear: BLACK});
  standard.draw(pass, instances);
  pass.end();
  frame.submit();
  // the view is 4.14 high and 6.21 wide, and each square is 2.07 wide
  checks.push({
    name: 'joints move the vertices, and not the node of the mesh',
    actual: readColors(target, [[0.34, 0.5], [0.66, 0.5], [0.5, 0.9], [0.1, 0.5]]),
    expected: ['#ff0000', '#00ff00', '#000000', '#000000'],
  });
};

type DrawScene = (pass: Pass) => void;

/** Looks down at the ground, and returns the colors at points of x. A thing at x = 0 and y = 1 has its shadow at x = 1. */
const readShadow = (
  gpu: Gpu,
  drawCasters: DrawScene,
  drawGround: DrawScene,
  xs: readonly number[],
  {direction = new Vector3(1, -1, 0), z = 0, radius = 5, shadowSamples = 9 as 1 | 9 | 25} = {},
): string[] => {
  const light = new DirectionalLight({direction, color: WHITE});
  const camera = new PerspectiveCamera({
    position: new Vector3(0, 10, 0), target: Vector3.zero(), up: new Vector3(0, 0, -1),
    verticalFov: Math.PI / 4, near: 0.1, far: 200,
  });
  const shadow = gpu.createShadowMap({size: 1024});
  const target = createTarget(gpu, 4);
  const frame = gpu.beginFrame();
  const shadowPass = frame.beginShadowPass({target: shadow, light, center: Vector3.zero(), radius});
  drawCasters(shadowPass);
  drawGround(shadowPass);
  shadowPass.end();
  const pass = frame.beginPass({target, camera, light, shadow, shadowSamples, ambient: BLACK, clear: hex('#ff0000')});
  drawCasters(pass);
  drawGround(pass);
  pass.end();
  frame.submit();
  const height = 20 * Math.tan(Math.PI / 8);
  const colors = readColors(target, xs.map((x): Point => [0.5 + x / (height * 1.5), 0.5 + z / height]));
  shadow.dispose();
  return colors;
};

const checkShadow = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const planes = new PlaneRenderer(gpu);
  const drawWith = (instance: ModelInstance): DrawScene => (pass) => standard.draw(pass, [instance]);
  const place = (pack: AssetPack, x: number, y: number, z: number): ModelInstance => {
    const instance = pack.instantiate();
    instance.transform.position.set(x, y, z);
    return instance;
  };
  const ground = drawWith(place(BoxFactory.create({size: new Vector3(20, 1, 20), color: WHITE}), 0, -0.5, 0));
  const box = drawWith(place(BoxFactory.create({size: Vector3.one(), color: WHITE}), 0, 1, 0));
  const otherGround: DrawScene = (pass) => planes.draw(pass, {x: 0, y: 0, half: 10});
  const otherPlane: DrawScene = (pass) => planes.draw(pass, {x: 0, y: 1, half: 0.5});

  // 45 degrees is cos(45 deg) of the light, which is #db in sRGB
  const lit = '#dbdbdb';
  const xs = [-1.5, 1.2, 2.5];
  const expected = [lit, '#000000', lit];
  checks.push(
    {name: 'a box casts a shadow', actual: readShadow(gpu, box, ground, xs), expected},
    {name: 'another renderer casts on StandardRenderer', actual: readShadow(gpu, otherPlane, ground, xs), expected},
    {name: 'StandardRenderer casts on another renderer', actual: readShadow(gpu, box, otherGround, xs), expected},
  );

  // the left half is transparent
  const image = await createImage(2, 1, (context) => context.fillRect(1, 0, 1, 1));
  const createFlat = (material: Partial<AssetMaterial>): DrawScene => {
    const instance = place(createSquare(material), 0, 1, 0);
    instance.transform.rotation.rotateX(-Math.PI / 2);
    instance.transform.scale.set(0.25, 0.25, 0.25);
    return drawWith(instance);
  };
  const mask = createFlat({alphaMode: 'mask', baseColorTexture: {image, sampler: SAMPLER}});
  const blend = createFlat({alphaMode: 'blend', baseColor: Color.linear(1, 1, 1, 0.5)});
  // the shadow is from x = 0 to 2, and seen from the sun, x = 1.6 is 1.6 * cos(45 deg) = 1.13 away from the center
  checks.push(
    {name: 'a mask casts the shadow of what remains', actual: readShadow(gpu, mask, ground, [0.75, 1.25]), expected: [lit, '#000000']},
    {name: 'blend casts no shadow', actual: readShadow(gpu, blend, ground, [0.75, 1.25]), expected: [lit, lit]},
    {name: 'nothing outside the radius is in a shadow', actual: readShadow(gpu, box, ground, [1.2, 1.6], {radius: 1}), expected: ['#000000', lit]},
  );

  // a light from the side is where stripes would appear
  const row = Array.from({length: 200}, (_, i) => i / 50 - 2);
  for (const shadowSamples of [1, 9, 25] as const) {
    const stripes = [[1, -1, 0.3], [1, -0.2, 0.7], [0.2, -1, 0.1]].map(([x, y, z]) => {
      const options = {direction: new Vector3(x, y, z), z: 1, shadowSamples};
      return new Set([ground, otherGround].flatMap((draw) => readShadow(gpu, () => {}, draw, row, options))).size;
    });
    checks.push({name: `a surface has no stripes of its own shadow (samples ${shadowSamples})`, actual: stripes, expected: [1, 1, 1]});
  }

  // around the edge at x = 2, where a pixel of the shadow map is 0.055 long on the ground
  const edge = Array.from({length: 200}, (_, i) => 1.8 + i / 500);
  const widths = ([1, 9, 25] as const).map((shadowSamples) => {
    const colors = readShadow(gpu, box, ground, edge, {shadowSamples, radius: 20});
    return colors.filter((color) => color !== lit && color !== '#000000').length;
  });
  checks.push({
    name: `more samples make the edge of a shadow softer (${widths})`,
    actual: widths[0] < widths[1] && widths[1] < widths[2],
    expected: true,
  });
};

type Draw = (options: Partial<PassOptions>, drawScene: DrawScene, points: readonly Point[]) => string[];

const checkShader = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const target = createTarget(gpu, 4);
  const common = {target, camera: front, light: sun, ambient: BLACK, clear: WHITE};
  const box = BoxFactory.create({size: Vector3.one(), color: WHITE}).instantiate();
  const draw: Draw = (options, drawScene, points) => {
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({...common, ...options});
    drawScene(pass);
    pass.end();
    frame.submit();
    return readColors(target, points);
  };
  await checkShaderUniforms(gpu, standard, draw, box);
  await checkShaderLight(gpu, draw, box);
  await checkShaderView(gpu, draw);
  await checkShaderAlpha(gpu, standard, draw, box);
  await checkShaderMistakes(gpu);
  await checkCompute(gpu, draw);
  await checkCopies(gpu, standard);
  await checkFramebuffer(gpu, standard);
  await checkPicture(gpu, standard);
  await checkScreenShader(gpu);
};

const checkShaderUniforms = async (gpu: Gpu, standard: StandardRenderer, draw: Draw, box: ModelInstance): Promise<void> => {
  const tinted = await ShaderRenderer.create(gpu, TINTED);
  for (const colorMode of ['linear', 'srgbBlend', 'srgb'] as const) {
    const actual = draw({colorMode, clear: hex('#336699')}, (pass) => {
      tinted.draw(pass, [box], {uniforms: {offset: new Vector3(-1, 0, 0), strength: 1, tint: hex('#ef4444')}});
      tinted.draw(pass, [box], {uniforms: {offset: new Vector3(1, 0, 0), strength: 1, tint: hex('#14b8a6')}});
      standard.draw(pass, [box]);
    }, [[1 / 3, 0.5], [2 / 3, 0.5], [0.5, 0.5], [0.02, 0.02]]);
    checks.push({name: `uniforms keep the values of each draw (${colorMode})`, actual, expected: ['#ef4444', '#14b8a6', '#ffffff', '#336699']});
  }
};

const checkShaderLight = async (gpu: Gpu, draw: Draw, box: ModelInstance): Promise<void> => {
  const lights = await ShaderRenderer.create(gpu, LIGHTS);
  checks.push({
    name: 'light functions add up',
    actual: draw({ambient: Color.linear(0.25, 0.5, 0)}, (pass) => lights.draw(pass, [box]), [[0.5, 0.5]]),
    // ambient only in red, the sun only in green, and the difference of their sum in blue
    expected: ['#89ff00'],
  });
};

/** Looks at the direction to the camera from x = 2/3 of the screen, where the front of the box is */
const checkShaderView = async (gpu: Gpu, draw: Draw): Promise<void> => {
  const view = await ShaderRenderer.create(gpu, VIEW_DIRECTION);
  const wide = BoxFactory.create({size: new Vector3(4, 1, 1), color: WHITE}).instantiate();
  const readDirection = (camera: Camera): number[] => {
    const [color] = draw({camera, colorMode: 'srgb'}, (pass) => view.draw(pass, [wide]), [[2 / 3, 0.5]]);
    return [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
  };
  const side = -Math.tan(Math.PI / 8) * 1.5 / 3;
  const flat: Camera = {
    writeViewProjection: (aspect, out) => out.orthographic(-aspect * 2, aspect * 2, -2, 2, -10, 10, {depthZeroToOne: true}),
  };
  for (const [name, camera, x] of [['perspective', front, side], ['orthographic', flat, 0]] as const) {
    const expected = [x, 0, 1].map((value) => (value / Math.hypot(x, 1) * 0.5 + 0.5) * 255);
    const actual = readDirection(camera);
    checks.push({
      name: `the direction to a camera is known from its matrix (${name}: ${actual})`,
      actual: actual.every((value, i) => Math.abs(value - expected[i]) < 2),
      expected: true,
    });
  }
};

/** The left half of the shape has alpha 0.2 */
const checkShaderAlpha = async (gpu: Gpu, standard: StandardRenderer, draw: Draw, box: ModelInstance): Promise<void> => {
  const ground = BoxFactory.create({size: new Vector3(20, 1, 20), color: WHITE}).instantiate();
  ground.transform.position.set(0, -0.5, 0);
  const actual: Record<string, readonly string[][]> = {};
  for (const alphaMode of ['opaque', 'mask', 'blend'] as const) {
    const striped = await ShaderRenderer.create(gpu, {...STRIPED, alphaMode});
    const uniforms = {height: 0};
    const colors = draw({colorMode: 'srgb'}, (pass) => striped.draw(pass, [box], {uniforms}), [[0.45, 0.5], [0.55, 0.5]]);
    // moved up only by the shader. The box is hollow where it is cut, so only its top stops the sun at 2.75.
    const shadow = readShadow(
      gpu, (pass) => striped.draw(pass, [box], {uniforms: {height: 2}}), (pass) => standard.draw(pass, [ground]), [1.2, 2.75, 3.5],
    );
    actual[alphaMode] = [colors, shadow];
  }
  const [lit, dark] = ['#dbdbdb', '#000000'];
  checks.push({
    name: 'alphaMode replaces that of the material, and shadows follow both functions',
    actual,
    expected: {
      opaque: [[dark, dark], [dark, dark, lit]],
      mask: [['#ffffff', dark], [lit, dark, lit]],
      blend: [['#cccccc', dark], [lit, lit, lit]],
    },
  });
};

/** A compute shader moves marks, which a renderer draws in the same frame */
const checkCompute = async (gpu: Gpu, draw: Draw): Promise<void> => {
  const x = [-2.5, -1.5, -0.5, 1.5, 1.5];
  const colors = [[0.4, 0, 0], [0, 0.4, 0], [0, 0, 0.4], [0.4, 0, 0], [0, 0.4, 0]];
  const marks = gpu.createStorageBuffer({
    fields: Mark, count: 5, init: (i) => ({x: x[i], color: new Vector3(colors[i][0], colors[i][1], colors[i][2])}),
  });
  const move = await ComputeShader.create(gpu, MOVE);
  const renderer = await ShaderRenderer.create(gpu, MARKS);
  const box = BoxFactory.create({size: new Vector3(0.5, 0.5, 0.5), color: WHITE}).instantiate();

  const target = createTarget(gpu, 4);
  const frame = gpu.beginFrame();
  // the last two stay, because the count is 3
  frame.compute(move, {count: 3, uniforms: {step: 0.25}, buffers: {marks}});
  frame.compute(move, {count: 3, uniforms: {step: 0.75}, buffers: {marks}});
  const pass = frame.beginPass({target, camera: front, light: sun, colorMode: 'srgb', clear: hex('#333333')});
  renderer.drawCopies(pass, box, {count: 5, buffers: {marks}});
  pass.end();
  frame.submit();
  const toScreen = (place: number): Point => [0.5 + place / (4.75 * 2 * Math.tan(Math.PI / 8) * 1.5), 0.5];
  checks.push({
    name: 'copies are where the compute shader moved them, and add their light',
    actual: readColors(target, [-1.5, -0.5, 0.5, 1.5, 0].map(toScreen)),
    // half of 0.4 is added to 0.2, and the last two are at the same place
    expected: ['#663333', '#336633', '#333366', '#666633', '#333333'],
  });

  // the result remains in the next frame
  const actual = draw({colorMode: 'srgb', clear: BLACK}, (next) => renderer.drawCopies(next, box, {count: 1, buffers: {marks}}), [toScreen(-1.5)]);
  checks.push({name: 'a storage buffer keeps its items', actual, expected: ['#330000']});
  marks.dispose();

  const code = 'fn compute(index: u32) {\n  marks[index].y = 1.0;\n}';
  const message = await ComputeShader.create(gpu, {buffers: MOVE.buffers, code}).then(() => 'no error', String);
  checks.push({name: `a mistake in a compute shader throws (${message})`, actual: message.includes('the compute code, line 2:'), expected: true});
};

/** A box behind a pillar, which a shader may draw in front of it */
const checkFramebuffer = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const [record, ghost, reader] = await Promise.all([ShaderRenderer.create(gpu, RECORD), ShaderRenderer.create(gpu, GHOST), ShaderRenderer.create(gpu, READ)]);
  const pillar = BoxFactory.create({size: Vector3.one(), color: hex('#14b8a6')}).instantiate();
  const behind = BoxFactory.create({size: new Vector3(4, 1, 1), color: hex('#ef4444')}).instantiate();
  behind.transform.position.set(0, 0, -2);
  for (const samples of [1, 4] as const) {
    const target = createTarget(gpu, samples);
    const scene = gpu.createFramebuffer({size: target, textures: Scene});
    const clear = {depth: 1, priority: 0, place: new Vector2(0, 0), color: new Vector4(0, 0, 0, 0)};
    const common = {target, camera: front, light: sun, ambient: BLACK};
    const write = (frame: ReturnType<Gpu['beginFrame']>): void => {
      const pass = frame.beginFramebufferPass({target: scene, camera: front, clear});
      record.draw(pass, [pillar], {uniforms: {priority: 100}});
      pass.end();
    };
    const read = (priority: number, z = -2): string[] => {
      behind.transform.position.set(0, 0, z);
      const frame = gpu.beginFrame();
      write(frame);
      const pass = frame.beginPass({...common, clear: WHITE});
      standard.draw(pass, [pillar]);
      pass.end();
      const next = frame.beginPass(common);
      ghost.draw(next, [behind], {uniforms: {priority}, textures: {scene}});
      next.end();
      frame.submit();
      const {width} = target.canvas;
      // two pixels next to each other on the pillar, and one beside it
      return readColors(target, [[0.5 + 0.5 / width, 0.5], [0.5 + 1.5 / width, 0.5], [0.3, 0.5]]);
    };
    const [green, red] = ['#14b8a6', '#ef4444'];
    checks.push({
      name: `a framebuffer decides what is seen through a pillar (samples ${samples})`,
      actual: {higher: read(200), lower: read(50), same: read(100), nearer: read(50, 2)},
      expected: {higher: [green, red, red], lower: [green, green, red], same: [green, green, red], nearer: [red, red, red]},
    });

    behind.transform.position.set(0, 0, 0);
    behind.transform.scale.set(1, 1, 1.1);
    const frame = gpu.beginFrame();
    write(frame);
    const pass = frame.beginPass({...common, colorMode: 'srgb'});
    reader.draw(pass, [behind], {textures: {scene}});
    pass.end();
    frame.submit();
    behind.transform.scale.set(1, 1, 1);
    // x = 0.25 on the front of the pillar
    const point: Point = [0.5 + 0.25 / (4.5 * 2 * Math.tan(Math.PI / 8) * 1.5), 0.5];
    const blue = Math.round(hex('#14b8a6').b * 255);
    checks.push({
      name: `every texture of a framebuffer keeps its own numbers (samples ${samples})`,
      actual: readColors(target, [point])[0].replace(/^#(3f|40|41)/, '#40'),
      expected: `#4064${blue.toString(16)}`,
    });
    scene.dispose();
  }
};

/** Must be called in the same task as `frame.submit()` */
const readPixels = (target: CanvasTarget): Uint8ClampedArray => {
  return copyPicture(target).getImageData(0, 0, target.canvas.width, target.canvas.height).data;
};

/** How many numbers of two pictures differ, except by rounding */
const countDifferences = (a: Uint8ClampedArray, b: Uint8ClampedArray, isCounted: (i: number) => boolean = () => true): number => {
  return a.filter((value, i) => Math.abs(value - b[i]) > 1 && isCounted(i)).length;
};

/** Models drawn to a framebuffer, and then shown on the screen */
const checkPicture = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const show = await ScreenShader.create(gpu, SHOW);
  const solid = BoxFactory.create({size: Vector3.one(), color: hex('#14b8a6')}).instantiate();
  solid.transform.rotation.setAxisAndAngle(new Vector3(0, 0, 1), 0.3);
  const glass = createSquare({alphaMode: 'blend', baseColor: hex('#ef444480')}).instantiate();
  glass.transform.position.set(0.4, 0.2, 1);
  const pictures: {direct: Uint8ClampedArray; shown: Uint8ClampedArray}[] = [];
  for (const samples of [1, 4] as const) {
    const direct = createTarget(gpu, samples);
    const shown = createTarget(gpu, samples);
    const picture = gpu.createFramebuffer({size: shown, textures: Picture, samples});
    const draw = (target: PassOptions['target'], clear: Color, viewport?: Viewport): void => {
      const pass = frame.beginPass({target, camera: front, light: sun, clear, viewport});
      standard.draw(pass, [solid, glass]);
      pass.end();
    };
    const corner = {x: 0, y: 0, width: 0.4, height: 0.4};
    let frame = gpu.beginFrame();
    draw(direct, hex('#336699'));
    draw(direct, hex('#994433'), corner);
    draw(picture, hex('#336699'));
    draw(picture, hex('#994433'), corner);
    frame.runScreen(show, {target: shown, uniforms: {strength: 1}, textures: {picture}});
    frame.submit();
    pictures.push({direct: readPixels(direct), shown: readPixels(shown)});

    frame = gpu.beginFrame();
    const bright = new DirectionalLight({direction: forward, color: WHITE, intensity: 4});
    const wall = BoxFactory.create({size: new Vector3(20, 20, 1), color: WHITE}).instantiate();
    const light = frame.beginPass({target: picture, camera: front, light: bright, ambient: BLACK});
    standard.draw(light, [wall]);
    light.end();
    frame.runScreen(show, {target: shown, uniforms: {strength: hex('#808080').r / 4}, textures: {picture}});
    const over = frame.beginPass({target: shown, camera: front, light: sun, ambient: BLACK});
    standard.draw(over, [solid]);
    over.end();
    frame.submit();
    checks.push({
      name: `a framebuffer keeps light brighter than 1, and a pass is drawn over a screen shader (samples ${samples})`,
      actual: readColors(shown, [[0.05, 0.05], [0.5, 0.5]]), expected: ['#808080', '#14b8a6'],
    });
  }

  // Some GPUs calculate the average of MSAA of a canvas in sRGB, and that of a framebuffer is always linear.
  // So the edges, which are where MSAA changes the picture, may differ a little.
  const [plain, smooth] = pictures;
  const isInside = (i: number): boolean => plain.direct[i] === smooth.direct[i];
  checks.push({
    name: 'a picture in a framebuffer is the same as on the screen',
    actual: [countDifferences(plain.direct, plain.shown), countDifferences(smooth.direct, smooth.shown, isInside)], expected: [0, 0],
  }, {
    name: 'MSAA smooths the edges in a framebuffer',
    actual: countDifferences(plain.shown, smooth.shown) > 1000, expected: true,
  });
};

const checkScreenShader = async (gpu: Gpu): Promise<void> => {
  const [halves, compare, place] = await Promise.all([ScreenShader.create(gpu, HALVES), ScreenShader.create(gpu, COMPARE), ScreenShader.create(gpu, PLACE)]);
  const target = createTarget(gpu, 1);
  const picture = gpu.createFramebuffer({size: {width: 2, height: 1}, textures: Picture});
  let frame = gpu.beginFrame();
  frame.runScreen(halves, {target: picture});
  frame.runScreen(compare, {target, textures: {picture}});
  frame.submit();
  const [left, right, blended, edge] = readColors(target, [[0.45, 0.25], [0.55, 0.25], [0.5, 0.75], [0.1, 0.75]]);
  checks.push({
    name: `gs_read_ keeps pixels and gs_sample_ blends them (${blended})`,
    // half of the light is #bc in sRGB, and the center of the pixel may be a little beside the middle
    actual: [left, right, Math.abs(toLevel(blended) - 0xbc) <= 2, edge], expected: ['#000000', '#ffffff', true, '#000000'],
  });

  frame = gpu.beginFrame();
  frame.runScreen(place, {target});
  frame.submit();
  const colors = readColors(target, [[0.25, 0.75], [0.75, 0.25]]).map(Color.fromHex);
  const actual = colors.flatMap(({r, g, b}) => [r, g, b]).map((value) => Math.round(value * 20) / 20);
  checks.push({name: 'a screen shader knows the place of each pixel', actual, expected: [0.25, 0.75, 0, 0.75, 0.25, 0]});
  const message = await ScreenShader.create(gpu, {fragment: 'fn shade(pixel: gs_Pixel) -> gs_Output {\n  return nothing;\n}'}).then(() => 'no error', String);
  checks.push({name: `a mistake in a screen shader throws (${message})`, actual: message.includes('the fragment code, line 2:'), expected: true});
};

/** One copy must look the same as the instance, whatever was drawn before it */
const checkCopies = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const pack = await GltfLoader.load('/Fox.gltf');
  const plain = await ShaderRenderer.create(gpu);
  if (!pack) {
    return;
  }
  const fox = pack.instantiate();
  fox.applyAnimation('Run', 0.3);
  const other = pack.instantiate();
  other.transform.position.set(0, 0, 90);
  const camera = new PerspectiveCamera({
    position: new Vector3(200, 40, 0), target: new Vector3(0, 40, 0), up: new Vector3(0, 1, 0), verticalFov: Math.PI / 4, near: 1, far: 1000,
  });
  const grid = Array.from({length: 2400}, (_, i): Point => [(i % 60 + 0.5) / 60, (Math.floor(i / 60) + 0.5) / 40]);
  const target = createTarget(gpu, 4);
  const read = (drawFox: DrawScene): string => {
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera, light: sun, ambient: WHITE});
    standard.draw(pass, [other]);
    drawFox(pass);
    pass.end();
    frame.submit();
    return readColors(target, grid).join();
  };
  const expected = read((pass) => standard.draw(pass, [fox]));
  checks.push({
    name: 'a copy of an animated model looks the same as the model',
    actual: [read((pass) => plain.drawCopies(pass, fox, {count: 1})) === expected, read(() => {}) === expected],
    expected: [true, false],
  });
};

const checkShaderMistakes = async (gpu: Gpu): Promise<void> => {
  const vertex = '\nfn moveVertex(vertex: gs_Vertex) -> gs_Vertex {\n  return vertex;\n}\n';
  const fragment = 'fn shade(surface: gs_Surface) -> gs_Output {\n  let x = gs_uniforms.nothing;\n  return gs_createOutput(surface);\n}';
  const message = await ShaderRenderer.create(gpu, {uniforms: {time: 'f32'}, vertex, fragment}).then(() => 'no error', String);
  checks.push({
    name: `a mistake in a shader throws with its line (${message})`,
    actual: message.includes('the fragment code, line 2:\n  let x = gs_uniforms.nothing;'),
    expected: true,
  });
};

const checkFox = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const pack = await GltfLoader.load('/Fox.gltf');
  if (!pack) {
    errors.push('GltfLoader.load() returned null for the fox');
    return;
  }
  const target = createTarget(gpu, 4);
  const camera = new PerspectiveCamera({
    position: new Vector3(200, 40, 0), target: new Vector3(0, 40, 0), up: new Vector3(0, 1, 0),
    verticalFov: Math.PI / 4, near: 1, far: 1000,
  });
  const fox = pack.instantiate();
  /** Draws the fox, and returns colors on a grid */
  const read = (points: Point[]): string[] => {
    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target, camera, light: noSun, ambient: WHITE, clear: BLACK});
    standard.draw(pass, [fox]);
    pass.end();
    frame.submit();
    return readColors(target, points);
  };
  const grid = Array.from({length: 2400}, (_, i): Point => [(i % 60 + 0.5) / 60, (Math.floor(i / 60) + 0.5) / 40]);
  const countDifferences = (a: string[], b: string[]): number => a.filter((color, i) => color !== b[i]).length;

  const [body, corner] = read([[0.5, 0.45], [0.02, 0.02]]);
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(body.slice(start, start + 2), 16));
  checks.push({name: `the body of the fox is orange (${body})`, actual: [r > 150 && r > g && g > b, corner], expected: [true, '#000000']});

  const rest = read(grid);
  const silhouette = (colors: string[]): number => colors.filter((color) => color !== '#000000').length;
  fox.applyAnimation('Run', 0);
  const start = read(grid);
  fox.applyAnimation('Run', pack.getAnimationDuration('Run') / 2);
  const middle = read(grid);
  fox.applyAnimation('Run', 0);
  checks.push({
    name: `the fox runs (pixels: ${silhouette(rest)}, ${silhouette(start)}, ${silhouette(middle)})`,
    actual: [
      countDifferences(start, middle) > 50,
      countDifferences(start, read(grid)),
      // a broken skin scatters or shrinks the body
      [start, middle].every((colors) => Math.abs(silhouette(colors) / silhouette(rest) - 1) < 0.3),
    ],
    expected: [true, 0, true],
  });
};

/** Where a place of the world is on a target of 300x200 */
const toPoint = (camera: Camera, x: number, y: number, z: number): Point => {
  const matrix = Matrix4.identity();
  camera.writeViewProjection(1.5, matrix);
  const {elements: e} = matrix;
  const [cx, cy, , cw] = [0, 1, 2, 3].map((row) => e[row] * x + e[row + 4] * y + e[row + 8] * z + e[row + 12]);
  return [(cx / cw + 1) / 2, (1 - cy / cw) / 2];
};

const toLevel = (color: string): number => parseInt(color.slice(1, 3), 16);

/** Nothing here casts a shadow on what the camera sees, so a shadow map must not change the picture */
const checkCorners = (gpu: Gpu, standard: StandardRenderer): void => {
  // the ground continues below the walls, as it usually does
  const blocks = [[0, -0.5, 0, 20, 1, 20], [0, 2, -5, 20, 6, 1], [-5, 2, 0, 1, 6, 20], [0, 0, -4, 9, 2, 2]];
  const things = blocks.map(([x, y, z, width, height, depth]) => {
    const block = BoxFactory.create({size: new Vector3(width, height, depth), color: WHITE}).instantiate();
    block.transform.position.set(x, y, z);
    return block;
  });
  const light = new DirectionalLight({direction: new Vector3(-0.6, -1, -0.7), color: WHITE});
  const shadow = gpu.createShadowMap();
  const read = (samples: 1 | 4, hasShadow: boolean): Uint8ClampedArray => {
    const target = createTarget(gpu, samples);
    const frame = gpu.beginFrame();
    const shadowPass = frame.beginShadowPass({target: shadow, light, center: Vector3.zero(), radius: 15});
    standard.draw(shadowPass, things);
    shadowPass.end();
    const pass = frame.beginPass({target, camera: cameraAt(4, 5, 9), light, shadow: hasShadow ? shadow : undefined, ambient: BLACK});
    standard.draw(pass, things);
    pass.end();
    frame.submit();
    const {width, height} = target.canvas;
    return copyPicture(target).getImageData(0, 0, width, height).data;
  };
  const darkened = ([1, 4] as const).map((samples) => {
    const expected = read(samples, false);
    return read(samples, true).filter((value, i) => Math.abs(value - expected[i]) > 2).length;
  });
  checks.push({name: 'no shadow appears where sunny surfaces meet', actual: darkened, expected: [0, 0]});
  shadow.dispose();
};

/** Draws with occlusion and returns the colors at the points */
const createOcclusionReader = (gpu: Gpu, standard: StandardRenderer) => {
  return (camera: Camera, things: ModelInstance[], points: readonly Point[], options: Partial<PassOptions> & {strength?: number; draw?: DrawScene} = {}): string[] => {
    const target = createTarget(gpu, 4);
    const occlusion = gpu.createAmbientOcclusion(target);
    const frame = gpu.beginFrame();
    const depthPass = frame.beginDepthPass({target: occlusion, camera, radius: 1, strength: options.strength});
    standard.draw(depthPass, things);
    depthPass.end();
    const pass = frame.beginPass({target, camera, light: noSun, ambient: WHITE, clear: WHITE, occlusion, ...options});
    (options.draw ?? ((next: Pass) => standard.draw(next, things)))(pass);
    pass.end();
    frame.submit();
    const colors = readColors(target, points);
    occlusion.dispose();
    return colors;
  };
};

const checkOpenGround = (read: ReturnType<typeof createOcclusionReader>, ground: ModelInstance): void => {
  const grid = Array.from({length: 2400}, (_, i): Point => [(i % 60 + 0.5) / 60, (Math.floor(i / 60) + 0.5) / 40]);
  const flat: Camera = {
    writeViewProjection: (aspect, out) => {
      out.orthographic(-4 * aspect, 4 * aspect, -4, 4, -100, 100, {depthZeroToOne: true}).multiply(Matrix4.identity().lookAt(new Vector3(3, 2, 4), Vector3.zero(), new Vector3(0, 1, 0)));
    },
  };
  const cameras = {above: cameraAt(0.1, 8, 1), low: cameraAt(8, 1, 3), far: cameraAt(60, 30, 60), flat};
  // what is open everywhere must stay as it is
  const darkened = Object.values(cameras).map((camera) => read(camera, [ground], grid).filter((color) => color !== '#ffffff').length);
  checks.push({name: 'nothing darkens a flat ground', actual: darkened, expected: [0, 0, 0, 0]});
};

const checkOcclusion = async (gpu: Gpu, standard: StandardRenderer): Promise<void> => {
  const ground = BoxFactory.create({size: new Vector3(200, 1, 200), color: WHITE}).instantiate();
  ground.transform.position.set(0, -0.5, 0);
  const box = BoxFactory.create({size: new Vector3(2, 2, 2), color: WHITE}).instantiate();
  box.transform.position.set(0, 1, 0);
  const read = createOcclusionReader(gpu, standard);
  checkOpenGround(read, ground);
  const side = new PerspectiveCamera({
    position: new Vector3(0, 6, 10), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: Math.PI / 4, near: 0.1, far: 200,
  });
  const places = [1.1, 1.4, 2.2].map((z) => toPoint(side, 0, 0, z));
  const levels = read(side, [ground, box], places).map(toLevel);
  const strong = read(side, [ground, box], places, {strength: 2}).map(toLevel);
  const off = read(side, [ground, box], places, {strength: 0}).map(toLevel);
  checks.push({
    name: `the ground is darker near a box (${levels}, strong: ${strong})`,
    actual: [levels[0] < 230, levels[0] > 120, levels[0] < levels[1], levels[2], strong[0] < levels[0], off],
    expected: [true, true, true, 255, true, [255, 255, 255]],
  });

  const shaded = await ShaderRenderer.create(gpu, LIGHTS);
  const glass = await ShaderRenderer.create(gpu, {alphaMode: 'blend'});
  const sunOnly = {light: new DirectionalLight({direction: new Vector3(0, -1, 0), color: WHITE}), ambient: BLACK};
  const [near] = places;
  checks.push({
    name: 'occlusion darkens only the ambient light, of every renderer, and not what is transparent',
    actual: [
      read(side, [ground, box], [near], sunOnly),
      // ambient light is red in this shader, which is 0 in blue as long as the functions add up
      read(side, [ground, box], [near], {draw: (pass) => shaded.draw(pass, [ground, box])}).map((color) => toLevel(color) === levels[0] && color.endsWith('0000')),
      read(side, [ground, box], [near], {draw: (pass) => glass.draw(pass, [ground, box])}),
    ],
    expected: [['#ffffff'], [true], ['#ffffff']],
  });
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
  await checkTexture(gpu, standard);
  await checkAlpha(gpu, standard);
  await checkSettings(gpu, standard);
  checkSkin(gpu, standard);
  await checkShadow(gpu, standard);
  await checkShader(gpu, standard);
  await checkFox(gpu, standard);
  checkCorners(gpu, standard);
  await checkOcclusion(gpu, standard);
  checkCanvasSize(gpu);
  // errors of WebGPU arrive later
  await gpu.device.queue.onSubmittedWorkDone();
  gpu.dispose();
};

main()
  .catch((error: unknown) => errors.push(String(error)))
  .finally(() => fetch('/result', {method: 'POST', body: JSON.stringify({checks, errors})}));
