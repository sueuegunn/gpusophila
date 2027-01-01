const TRIANGLES = 4;
const TRIANGLE_STRIP = 5;
const TRIANGLE_FAN = 6;

/** Converts every way of connecting vertices to a list of triangles */
const toTriangleList = (indices: ArrayLike<number>, mode: number): ArrayLike<number> => {
  if (mode === TRIANGLES) {
    return indices;
  }
  if (mode !== TRIANGLE_STRIP && mode !== TRIANGLE_FAN) {
    throw new Error('it has points or lines, which are not supported');
  }

  const list: number[] = [];
  for (let i = 0; i + 2 < indices.length; i++) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    if (mode === TRIANGLE_FAN) {
      list.push(b, c, indices[0]);
    } else {
      // every other triangle of a strip is reversed
      list.push(...(i % 2 === 0 ? [a, b, c] : [a, c, b]));
    }
  }
  return list;
};

/** Copies the elements in the order of indices, so that no vertex is shared */
const expand = (values: ArrayLike<number>, components: number, indices: ArrayLike<number>): Float64Array => {
  const expanded = new Float64Array(indices.length * components);
  for (let i = 0; i < indices.length; i++) {
    for (let component = 0; component < components; component++) {
      expanded[i * components + component] = values[indices[i] * components + component];
    }
  }
  return expanded;
};

/** Returns the normal of each face, for positions where every 3 vertices make a triangle */
const calculateFlatNormals = (p: ArrayLike<number>): Float64Array => {
  const normals = new Float64Array(p.length);
  for (let i = 0; i + 8 < p.length; i += 9) {
    const [ux, uy, uz] = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]];
    const [vx, vy, vz] = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    // a triangle without area is never drawn, so any normal is fine
    const length = Math.hypot(x, y, z) || 1;
    for (let vertex = 0; vertex < 9; vertex += 3) {
      normals.set([x / length, y / length, z / length], i + vertex);
    }
  }
  return normals;
};

export {calculateFlatNormals, expand, toTriangleList};
