import {expect, test} from 'bun:test';
import {Matrix4, Quaternion, Vector3, Vector4} from 'mathue';
import {Color, PerspectiveCamera, Transform} from '../src/index.ts';
import {BoxFactory} from '../src/asset/BoxFactory.ts';
import {calculateCanvasSize} from '../src/gpu/CanvasTarget.ts';
import {defineStruct} from '../src/gpu/struct.ts';
import {toPixelRect} from '../src/gpu/Viewport.ts';

test('Color.fromHex() converts sRGB to linear, but not alpha', () => {
  const color = Color.fromHex('#80808080');
  expect(color.r).toBeCloseTo(0.2159, 4);
  expect(color.a).toBeCloseTo(128 / 255);
  expect(Color.fromHex('#0af')).toEqual(Color.fromHex('#00aaff'));
  expect(() => Color.fromHex('0f766e')).toThrow('not a hex color');
});

test('Transform.clone() does not share its vectors', () => {
  const transform = new Transform();
  transform.clone().position.set(1, 2, 3);
  expect(transform.position.isZero()).toBe(true);
});

test('defineStruct() follows the alignment of WGSL', () => {
  const {offsets, byteSize, wgsl} = defineStruct('Sample', {a: 'f32', b: 'vec3f', c: 'f32', d: 'mat3x3f', e: 'vec2f'});
  // in floats: vec3f is aligned to 4 but takes 3, so c fits right after b
  expect(offsets).toEqual({a: 0, b: 4, c: 7, d: 8, e: 20});
  expect(byteSize).toBe(96);
  expect(wgsl).toContain('b: vec3f,');
});

test('the faces of a box look outward and are counterclockwise', () => {
  const pack = BoxFactory.create({size: new Vector3(2, 4, 6), color: Color.fromHex('#fff')});
  const {positions, normals, indices} = pack.roots[0].mesh!.primitives[0];
  const order = new Uint16Array(indices.buffer.data.buffer);
  const vector = (vertex: number, {data}: {data: Uint8Array<ArrayBuffer>}) => {
    const [x, y, z] = new Float32Array(data.buffer, vertex * 12, 3);
    return new Vector3(x, y, z);
  };

  expect(order.length).toBe(36);
  for (let i = 0; i < order.length; i += 3) {
    const [a, b, c] = [vector(order[i], positions), vector(order[i + 1], positions), vector(order[i + 2], positions)];
    const normal = vector(order[i], normals);
    const winding = b.subtract(a).cross(c.subtract(a)).normalize();
    expect(winding.dot(normal)).toBeCloseTo(1);
    expect(a.dot(normal)).toBeGreaterThan(0);
  }
  expect(Math.max(...new Float32Array(positions.data.buffer).filter((_, i) => i % 3 === 2))).toBe(3);
});

test('a camera by right sees the same as the one by up', () => {
  const common = {position: new Vector3(0, 0, 5), target: Vector3.zero(), verticalFov: 1, near: 0.1, far: 10};
  const byUp = Matrix4.identity();
  const byRight = Matrix4.identity();
  new PerspectiveCamera({...common, up: new Vector3(0, 1, 0)}).writeViewProjection(2, byUp);
  new PerspectiveCamera({...common, right: new Vector3(1, 0, 0)}).writeViewProjection(2, byRight);
  byUp.elements.forEach((value, i) => expect(byRight.elements[i]).toBeCloseTo(value));

  const [x, y] = new Vector4(1, 1, 0, 1).applyMatrix4(byUp).elements;
  expect(x).toBeGreaterThan(0);
  expect(y).toBeGreaterThan(0);
});

test('a camera that can see nothing is reported', () => {
  const camera = new PerspectiveCamera({
    position: Vector3.zero(), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  });
  expect(() => camera.writeViewProjection(1, Matrix4.identity())).toThrow('same point');
  camera.position.set(0, 0, 1);
  camera.verticalFov = 45;
  expect(() => camera.writeViewProjection(1, Matrix4.identity())).toThrow('radians');
});

test('the canvas size is limited without changing its aspect ratio', () => {
  expect(calculateCanvasSize({width: 400, height: 200}, 2, 8192)).toEqual({width: 800, height: 400});
  expect(calculateCanvasSize({width: 400, height: 200}, 2, 600)).toEqual({width: 600, height: 300});
  expect(calculateCanvasSize({width: 0, height: 0}, 2, 600)).toEqual({width: 1, height: 1});
});

test('adjacent viewports have neither gap nor overlap', () => {
  const thirds = [0, 1, 2].map((i) => toPixelRect({x: i / 3, y: 0, width: 1 / 3, height: 1}, 101, 10));
  expect(thirds[0].x + thirds[0].width).toBe(thirds[1].x);
  expect(thirds[1].x + thirds[1].width).toBe(thirds[2].x);
  expect(thirds[2].x + thirds[2].width).toBe(101);
  expect(() => toPixelRect({x: 0, y: 0, width: 400, height: 1}, 101, 10)).toThrow('ratios');
});

test('a transform applies scale, rotation and translation in this order', () => {
  const transform = new Transform(
    new Vector3(10, 0, 0), Quaternion.fromAxisAndAngle(new Vector3(0, 0, 1), Math.PI / 2), new Vector3(2, 1, 1),
  );
  const [x, y] = new Vector4(1, 0, 0, 1).applyMatrix4(transform.multiplyTo(Matrix4.identity())).elements;
  expect(x).toBeCloseTo(10);
  expect(y).toBeCloseTo(2);
});
