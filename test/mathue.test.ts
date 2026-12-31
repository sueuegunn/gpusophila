import {expect, test} from 'bun:test';
import {Matrix4, Vector4} from 'mathue';

// WebGPU clips depth to 0..1, unlike the -1..1 of WebGL.
test('mathue projects depth into the 0..1 range of WebGPU', () => {
  const near = 0.5;
  const far = 10;
  const projection = Matrix4.identity();
  projection.perspective(Math.PI / 2, near, far, 1, {depthZeroToOne: true});

  const depthAt = (z: number): number => {
    const [, , clipZ, clipW] = new Vector4(0, 0, z, 1).applyMatrix4(projection).elements;
    return clipZ / clipW;
  };

  expect(depthAt(-near)).toBeCloseTo(0);
  expect(depthAt(-far)).toBeCloseTo(1);
});
