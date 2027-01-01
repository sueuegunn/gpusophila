import type {Matrix4} from 'mathue';

interface Camera {
  /**
   * Writes the matrix from the world to the clip space, whose depth is 0..1
   * @param aspect width / height of the region to draw
   */
  writeViewProjection(aspect: number, out: Matrix4): void;
}

export type {Camera};
