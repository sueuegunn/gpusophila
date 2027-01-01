import type {AssetMesh, AssetPrimitive, AssetSkinning} from '../asset/AssetPack.ts';
import {toFloatBuffer, toIndices} from '../asset/buffers.ts';
import type {AccessorReader} from './AccessorReader.ts';
import type {MaterialReader} from './MaterialReader.ts';
import {calculateFlatNormals, expand, toTriangleList} from './triangles.ts';
import {at, type Gltf, type GltfIndex, type GltfPrimitive} from './types.ts';

const TRIANGLES = 4;

type Vertices = {
  readonly positions: Float64Array;
  readonly normals: Float64Array | null;
  readonly uvs: Float64Array;
  readonly joints: Float64Array | null;
  readonly weights: Float64Array | null;
};

/** glTF requires flat normals if a mesh has none, so its faces can not share vertices */
const flatten = ({positions, uvs, joints, weights}: Vertices, indices: ArrayLike<number>): Vertices => {
  const expanded = expand(positions, 3, indices);
  return {
    positions: expanded,
    normals: calculateFlatNormals(expanded),
    uvs: expand(uvs, 2, indices),
    joints: joints && expand(joints, 4, indices),
    weights: weights && expand(weights, 4, indices),
  };
};

/** Makes the weights of each vertex add up to 1, because otherwise it moves toward the origin */
const createSkinning = (joints: Float64Array, weights: Float64Array): AssetSkinning => {
  const normalized = new Float64Array(weights.length);
  for (let vertex = 0; vertex < weights.length; vertex += 4) {
    const sum = weights[vertex] + weights[vertex + 1] + weights[vertex + 2] + weights[vertex + 3];
    for (let i = vertex; i < vertex + 4; i++) {
      normalized[i] = sum > 0 ? weights[i] / sum : i === vertex ? 1 : 0;
    }
  }
  // joints without a weight may have any number in a file
  const used = joints.map((joint, i) => normalized[i] === 0 ? 0 : joint);
  return {
    joints: toFloatBuffer(used),
    weights: toFloatBuffer(normalized),
    jointCount: used.reduce((count, joint) => Math.max(count, joint + 1), 0),
  };
};

class MeshReader {
  private readonly gltf: Gltf;
  private readonly accessors: AccessorReader;
  private readonly materials: MaterialReader;
  /** Nodes that have the same mesh share it */
  private readonly meshes: Map<GltfIndex, AssetMesh>;

  constructor(gltf: Gltf, accessors: AccessorReader, materials: MaterialReader) {
    this.gltf = gltf;
    this.accessors = accessors;
    this.materials = materials;
    this.meshes = new Map();
  }

  read(index: GltfIndex): AssetMesh {
    let mesh = this.meshes.get(index);
    if (!mesh) {
      const {primitives} = at(this.gltf.meshes, index, 'meshes');
      mesh = {primitives: primitives.map((primitive) => this.createPrimitive(primitive))};
      this.meshes.set(index, mesh);
    }
    return mesh;
  }

  private createPrimitive(primitive: GltfPrimitive): AssetPrimitive {
    const source = this.readVertices(primitive);
    const sourceCount = source.positions.length / 3;
    const triangles = this.readTriangles(primitive, sourceCount);
    const isFlat = !source.normals;
    const {positions, normals, uvs, joints, weights} = isFlat ? flatten(source, triangles) : source;
    const vertexCount = isFlat ? triangles.length : sourceCount;
    return {
      positions: toFloatBuffer(positions),
      normals: toFloatBuffer(normals!),
      uvs: toFloatBuffer(uvs),
      skinning: joints && weights && createSkinning(joints, weights),
      indices: toIndices(isFlat ? Array.from(triangles, (_, index) => index) : triangles, vertexCount),
      material: this.materials.read(primitive.material),
    };
  }

  private readVertices({attributes, material}: GltfPrimitive): Vertices {
    if (attributes.POSITION === undefined) {
      throw new Error('a mesh has no POSITION');
    }
    const positions = this.accessors.read(attributes.POSITION, 'VEC3');
    const vertexCount = positions.length / 3;
    const read = (name: string, type: string, components: number): Float64Array | null => {
      if (attributes[name] === undefined) {
        return null;
      }
      const values = this.accessors.read(attributes[name], type);
      if (values.length !== vertexCount * components) {
        throw new Error(`the numbers of vertices of POSITION and ${name} are different`);
      }
      return values;
    };
    return {
      positions,
      normals: read('NORMAL', 'VEC3', 3),
      uvs: read(this.materials.getUvName(material), 'VEC2', 2) ?? new Float64Array(vertexCount * 2),
      joints: read('JOINTS_0', 'VEC4', 4),
      weights: read('WEIGHTS_0', 'VEC4', 4),
    };
  }

  private readTriangles({indices, mode = TRIANGLES}: GltfPrimitive, vertexCount: number): ArrayLike<number> {
    const order = indices === undefined
      ? Float64Array.from({length: vertexCount}, (_, index) => index)
      : this.accessors.read(indices, 'SCALAR');
    if (order.some((index) => index >= vertexCount)) {
      throw new Error('the indices of a mesh refer to a vertex that does not exist');
    }
    return toTriangleList(order, mode);
  }
}

export {MeshReader};
