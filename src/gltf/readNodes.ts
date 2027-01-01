import {Matrix4, Quaternion, Vector3} from 'mathue';
import type {AssetNode} from '../asset/AssetPack.ts';
import {Transform} from '../asset/Transform.ts';
import type {MeshReader} from './MeshReader.ts';
import {at, type Gltf, type GltfIndex, type GltfNode} from './types.ts';

type Elements = ConstructorParameters<typeof Matrix4>;

const toTransform = ({matrix, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1]}: GltfNode): Transform => {
  if (matrix) {
    const transform = new Transform();
    new Matrix4(...matrix as unknown as Elements).decompose(transform.position, transform.rotation, transform.scale);
    return transform;
  }
  const [x, y, z, w] = rotation;
  return new Transform(new Vector3(...translation), new Quaternion(w, x, y, z), new Vector3(...scale));
};

const findRoots = ({scene = 0, scenes, nodes = []}: Gltf): readonly GltfIndex[] => {
  if (scenes) {
    return at(scenes, scene, 'scenes').nodes ?? [];
  }
  const children = new Set(nodes.flatMap((node) => node.children ?? []));
  return [...nodes.keys()].filter((index) => !children.has(index));
};

/** Returns the root nodes of the default scene, with their descendants */
const readNodes = (gltf: Gltf, meshes: MeshReader): AssetNode[] => {
  const visited = new Set<GltfIndex>();
  const read = (index: GltfIndex): AssetNode => {
    if (visited.has(index)) {
      throw new Error(`nodes[${index}] has two parents, or is its own descendant`);
    }
    visited.add(index);
    const node = at(gltf.nodes, index, 'nodes');
    return {
      transform: toTransform(node),
      mesh: node.mesh === undefined ? undefined : meshes.read(node.mesh),
      children: (node.children ?? []).map(read),
    };
  };
  return findRoots(gltf).map(read);
};

export {readNodes};
