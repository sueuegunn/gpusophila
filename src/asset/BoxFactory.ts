import type {Vector3} from 'mathue';
import type {Color} from '../Color.ts';
import {AssetPack} from './AssetPack.ts';
import {toFloatBuffer, toIndices} from './buffers.ts';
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

class BoxFactory {
  /** Creates a box centered at the origin */
  static create({size, color}: BoxOptions): AssetPack {
    const half = [size.x / 2, size.y / 2, size.z / 2] as const;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    FACES.forEach(([normal, u, v], face) => {
      for (const [s, t] of CORNERS) {
        for (const axis of [0, 1, 2] as const) {
          positions.push((normal[axis] + u[axis] * s + v[axis] * t) * half[axis]);
        }
        normals.push(...normal);
        uvs.push((s + 1) / 2, (1 - t) / 2);
      }
      const first = face * CORNERS.length;
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    });

    const primitive = {
      positions: toFloatBuffer(positions),
      normals: toFloatBuffer(normals),
      uvs: toFloatBuffer(uvs),
      skinning: null,
      indices: toIndices(indices, positions.length / 3),
      material: {baseColor: color, baseColorTexture: null, alphaMode: 'opaque', alphaCutoff: 0.5, doubleSided: false},
    } as const;
    return new AssetPack([{transform: new Transform(), mesh: {primitives: [primitive]}, children: []}]);
  }
}

export {BoxFactory};
export type {BoxOptions};
