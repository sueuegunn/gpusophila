import {Vector3} from 'mathue';
import {Color, DirectionalLight, GltfLoader, PerspectiveCamera, type AssetPack} from '../../src/index.ts';

const UP = new Vector3(0, 1, 0);
const BACKGROUND = Color.fromHex('#f8fafc');
const AMBIENT = Color.linear(0.3, 0.3, 0.3);

const createSun = (): DirectionalLight => {
  return new DirectionalLight({direction: new Vector3(-1, -2, -2), color: Color.linear(1, 1, 1)});
};

const createCamera = (position: Vector3, target = Vector3.zero()): PerspectiveCamera => {
  return new PerspectiveCamera({position, target, up: UP, verticalFov: Math.PI / 4, near: 0.1, far: 5000});
};

const loadFox = (): Promise<AssetPack | null> => GltfLoader.load('/models/fox/Fox.gltf');

export {AMBIENT, BACKGROUND, UP, createCamera, createSun, loadFox};
