import {Vector3} from 'mathue';
import {
  Color, DirectionalLight, GltfLoader, Gpu, PerspectiveCamera, StandardRenderer, type AssetPack, type ModelInstance,
} from '../../src/index.ts';

const createFoxes = (pack: AssetPack): ModelInstance[] => [-90, 0, 90].map((x) => {
  const fox = pack.instantiate();
  fox.transform.position.set(x, 0, 0);
  return fox;
});

const main = async (): Promise<void> => {
  const gpu = await Gpu.request();
  const foxPack = await GltfLoader.load('/models/fox/Fox.gltf');
  if (!gpu || !foxPack) {
    document.body.textContent = 'Could not start. The reason is in the console.';
    return;
  }

  const screen = gpu.createCanvasTarget(document.querySelector('canvas')!);
  const standard = new StandardRenderer(gpu);

  const foxes = createFoxes(foxPack);

  const camera = new PerspectiveCamera({
    position: new Vector3(0, 120, 300),
    target: new Vector3(0, 35, 0),
    up: new Vector3(0, 1, 0),
    verticalFov: Math.PI / 4,
    near: 1,
    far: 1000,
  });
  const light = new DirectionalLight({direction: new Vector3(-1, -2, -2), color: Color.linear(1, 1, 1)});
  const ambient = Color.linear(0.3, 0.3, 0.3);
  const background = Color.fromHex('#f8fafc');
  const up = new Vector3(0, 1, 0);

  const render = (milliseconds: number): void => {
    foxes.forEach((fox, index) => fox.transform.rotation.setAxisAndAngle(up, milliseconds / 1500 + index));

    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target: screen, clear: background, camera, light, ambient});
    standard.draw(pass, foxes);
    pass.end();
    frame.submit();

    requestAnimationFrame(render);
  };
  requestAnimationFrame(render);
};

void main();
