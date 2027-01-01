import {Vector3} from 'mathue';
import {BoxFactory, Color, GltfLoader, type AssetPack} from '../../src/index.ts';
import type {Demo} from '../Demo.ts';
import {BACKGROUND, UP, createCamera, createSun} from './common.ts';

type Material = {
  readonly color: readonly [number, number, number, number];
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly texture?: string;
};

/** White circles on a transparent background */
const createDots = (): string => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  for (let i = 0; i < 16; i++) {
    context.beginPath();
    context.arc((i % 4 + 0.5) * 64, (Math.floor(i / 4) + 0.5) * 64, 24, 0, Math.PI * 2);
    context.fill();
  }
  return canvas.toDataURL();
};

/** A double-sided square of 2x2, made as a glTF file because only glTF has these materials */
const loadPanel = ({color, alphaMode, texture}: Material): Promise<AssetPack | null> => {
  const data = Float32Array.of(-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0);
  const bytes = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
  const baseColorTexture = texture ? {index: 0} : undefined;
  const gltf = {
    asset: {version: '2.0'},
    nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, mode: 5, material: 0}]}],
    materials: [{pbrMetallicRoughness: {baseColorFactor: color, baseColorTexture}, alphaMode, doubleSided: true}],
    textures: texture ? [{source: 0}] : [],
    images: texture ? [{uri: texture}] : [],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 4, type: 'VEC3'},
      {bufferView: 0, byteOffset: 48, componentType: 5126, count: 4, type: 'VEC2'},
    ],
    bufferViews: [{buffer: 0, byteLength: data.byteLength}],
    buffers: [{uri: `data:application/octet-stream;base64,${bytes}`, byteLength: data.byteLength}],
  };
  return GltfLoader.load(`data:application/json,${encodeURIComponent(JSON.stringify(gltf))}`);
};

const alphaDemo: Demo = {
  id: 'alpha',
  title: '半透明と切り抜き',
  description: '手前の赤と青は BLEND（半透明）、左の水玉は MASK（切り抜き）です。どれも裏から見えます。',
  create: async ({screen, standard}) => {
    const glassPacks = await Promise.all([
      loadPanel({color: [0.9, 0.05, 0.05, 0.5], alphaMode: 'BLEND'}),
      loadPanel({color: [0.05, 0.1, 0.9, 0.5], alphaMode: 'BLEND'}),
    ]);
    const dotsPack = await loadPanel({color: [0.9, 0.4, 0.02, 1], alphaMode: 'MASK', texture: createDots()});
    const [redPack, bluePack] = glassPacks;
    if (!redPack || !bluePack || !dotsPack) {
      return null;
    }
    const boxPack = BoxFactory.create({size: Vector3.one(), color: Color.fromHex('#14b8a6')});
    const box = boxPack.instantiate();
    const dots = dotsPack.instantiate();
    dots.transform.position.set(-2.6, 0, 0);
    // from far to near, because both are transparent
    const glasses = [bluePack.instantiate(), redPack.instantiate()];
    glasses[0].transform.position.set(0.9, 0.3, 1);
    glasses[1].transform.position.set(0, -0.3, 1.6);

    const camera = createCamera(new Vector3(0, 1, 7));
    const light = createSun();
    return {
      packs: [redPack, bluePack, dotsPack, boxPack],
      draw: (frame, seconds) => {
        box.transform.rotation.setAxisAndAngle(UP, seconds);
        dots.transform.rotation.setAxisAndAngle(UP, seconds);
        const pass = frame.beginPass({target: screen, clear: BACKGROUND, camera, light});
        standard.draw(pass, [box, dots, ...glasses]);
        pass.end();
      },
    };
  },
};

export {alphaDemo, loadPanel};
