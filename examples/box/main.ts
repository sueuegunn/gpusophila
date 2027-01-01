import {Vector3} from 'mathue';
import {BoxFactory, Color, DirectionalLight, Gpu, PerspectiveCamera, StandardRenderer} from '../../src/index.ts';

const main = async (): Promise<void> => {
  const gpu = await Gpu.request({
    onLost: () => {
      document.body.textContent = 'The GPU was lost. Please reload this page.';
    },
  });
  if (!gpu) {
    document.body.textContent = 'WebGPU is not available in this browser.';
    return;
  }

  const screen = gpu.createCanvasTarget(document.querySelector('canvas')!, {samples: 4});
  const standard = new StandardRenderer(gpu);

  const boxPack = BoxFactory.create({size: new Vector3(2, 1, 1), color: Color.fromHex('#14b8a6')});
  const box = boxPack.instantiate();

  const camera = new PerspectiveCamera({
    position: new Vector3(0, 2, 5),
    target: Vector3.zero(),
    up: new Vector3(0, 1, 0),
    verticalFov: Math.PI / 4,
    near: 0.1,
    far: 100,
  });
  const light = new DirectionalLight({
    direction: new Vector3(-1, -2, -1),
    color: Color.linear(1, 1, 1),
  });
  const background = Color.fromHex('#f8fafc');
  const up = new Vector3(0, 1, 0);

  const render = (milliseconds: number): void => {
    box.transform.rotation.setAxisAndAngle(up, milliseconds / 1000);

    const frame = gpu.beginFrame();
    const pass = frame.beginPass({target: screen, clear: background, camera, light});
    standard.draw(pass, [box]);
    pass.end();
    frame.submit();

    requestAnimationFrame(render);
  };
  requestAnimationFrame(render);
};

void main();
