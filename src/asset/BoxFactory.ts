import type {Vector3} from 'mathue';
import type {Color} from '../Color.ts';
import {AssetPack} from './AssetPack.ts';
import {Transform} from './Transform.ts';

type BoxOptions = {
  /** Lengths of the edges */
  readonly size: Vector3;
  readonly color: Color;
};

// [normal, u, v] of each face, where u x v = normal so that the front is counterclockwise
const FACES = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
] as const;

const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

const FLOATS_PER_VERTEX = 6;
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;

class BoxFactory {
  /** Creates a box centered at the origin */
  static create({size, color}: BoxOptions): AssetPack {
    const half = [size.x / 2, size.y / 2, size.z / 2] as const;
    const vertices: number[] = [];
    const indices: number[] = [];

    for (const [normal, u, v] of FACES) {
      const first = vertices.length / FLOATS_PER_VERTEX;
      for (const [s, t] of CORNERS) {
        for (const axis of [0, 1, 2] as const) {
          vertices.push((normal[axis] + u[axis] * s + v[axis] * t) * half[axis]);
        }
        vertices.push(...normal);
      }
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }

    const vertexBuffer = {data: new Uint8Array(Float32Array.from(vertices).buffer)};
    const indexBuffer = {data: new Uint8Array(Uint16Array.from(indices).buffer)};
    const byteStride = FLOATS_PER_VERTEX * FLOAT_BYTES;
    const mesh = {
      primitives: [{
        position: {buffer: vertexBuffer, format: 'float32x3', byteOffset: 0, byteStride},
        normal: {buffer: vertexBuffer, format: 'float32x3', byteOffset: 3 * FLOAT_BYTES, byteStride},
        indices: {buffer: indexBuffer, format: 'uint16', byteOffset: 0, count: indices.length},
        material: {baseColor: color},
      }],
    } as const;
    return new AssetPack([{transform: new Transform(), mesh, children: []}], [vertexBuffer, indexBuffer]);
  }
}

export {BoxFactory};
export type {BoxOptions};
