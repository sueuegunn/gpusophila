import type {AssetMesh, AssetPrimitive} from '../asset/AssetPack.ts';
import {toFloatBuffer, toIndices} from '../asset/buffers.ts';
import type {AccessorReader} from './AccessorReader.ts';
import type {MaterialReader} from './MaterialReader.ts';
import {calculateFlatNormals, expand, toTriangleList} from './triangles.ts';
import {at, type Gltf, type GltfIndex, type GltfPrimitive} from './types.ts';

const TRIANGLES = 4;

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
    const {attributes, material} = primitive;
    if (attributes.POSITION === undefined) {
      throw new Error('a mesh has no POSITION');
    }
    const positions = this.accessors.read(attributes.POSITION, 'VEC3');
    const vertexCount = positions.length / 3;
    const uvIndex = attributes[this.materials.getUvName(material)];
    const uvs = uvIndex === undefined ? new Float64Array(vertexCount * 2) : this.accessors.read(uvIndex, 'VEC2');
    const indices = this.readTriangles(primitive, vertexCount);

    if (attributes.NORMAL === undefined) {
      return this.createFlat(positions, uvs, indices, material);
    }
    const normals = this.accessors.read(attributes.NORMAL, 'VEC3');
    if (normals.length / 3 !== vertexCount || uvs.length / 2 !== vertexCount) {
      throw new Error('the attributes of a mesh have different numbers of vertices');
    }
    return {
      positions: toFloatBuffer(positions),
      normals: toFloatBuffer(normals),
      uvs: toFloatBuffer(uvs),
      indices: toIndices(indices, vertexCount),
      material: this.materials.read(material),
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

  /** glTF requires flat normals if a mesh has none, so its faces can not share vertices */
  private createFlat(
    positions: Float64Array,
    uvs: Float64Array,
    indices: ArrayLike<number>,
    material: GltfIndex | undefined,
  ): AssetPrimitive {
    const expanded = expand(positions, 3, indices);
    return {
      positions: toFloatBuffer(expanded),
      normals: toFloatBuffer(calculateFlatNormals(expanded)),
      uvs: toFloatBuffer(expand(uvs, 2, indices)),
      indices: toIndices(Array.from(indices, (_, index) => index), indices.length),
      material: this.materials.read(material),
    };
  }
}

export {MeshReader};
