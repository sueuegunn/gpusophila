import {Matrix4, Quaternion, Vector3} from 'mathue';
import type {AssetMesh, AssetNode, AssetSkin} from '../asset/AssetPack.ts';
import {Transform} from '../asset/Transform.ts';
import type {AccessorReader} from './AccessorReader.ts';
import type {MeshReader} from './MeshReader.ts';
import {at, type Gltf, type GltfIndex, type GltfNode} from './types.ts';

type Elements = ConstructorParameters<typeof Matrix4>;
type PendingSkin = AssetSkin & {readonly joints: AssetNode[]};

const toMatrix = (elements: ArrayLike<number>): Matrix4 => new Matrix4(...Array.from(elements) as unknown as Elements);

const toTransform = ({matrix, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1]}: GltfNode): Transform => {
  if (matrix) {
    const transform = new Transform();
    toMatrix(matrix).decompose(transform.position, transform.rotation, transform.scale);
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

/** Reads the default scene: its nodes, and the skins that they have */
class SceneReader {
  /** The nodes that were read, by their index in the file */
  readonly nodes: Map<GltfIndex, AssetNode>;
  private readonly gltf: Gltf;
  private readonly accessors: AccessorReader;
  private readonly meshes: MeshReader;
  private readonly visited: Set<GltfIndex>;
  private readonly skins: Map<GltfIndex, PendingSkin>;

  constructor(gltf: Gltf, accessors: AccessorReader, meshes: MeshReader) {
    this.nodes = new Map();
    this.gltf = gltf;
    this.accessors = accessors;
    this.meshes = meshes;
    this.visited = new Set();
    this.skins = new Map();
  }

  /** Returns the root nodes, with their descendants */
  read(): AssetNode[] {
    const roots = findRoots(this.gltf).map((index) => this.readNode(index));
    // a skin may come before its joints, so they are connected after every node was read
    for (const [index, skin] of this.skins) {
      for (const joint of at(this.gltf.skins, index, 'skins').joints) {
        skin.joints.push(this.getJoint(joint, index));
      }
    }
    return roots;
  }

  private getJoint(joint: GltfIndex, skinIndex: GltfIndex): AssetNode {
    const node = this.nodes.get(joint);
    if (!node) {
      throw new Error(`skins[${skinIndex}] has a joint nodes[${joint}], which is not in the scene`);
    }
    return node;
  }

  private readNode(index: GltfIndex): AssetNode {
    if (this.visited.has(index)) {
      throw new Error(`nodes[${index}] has two parents, or is its own descendant`);
    }
    this.visited.add(index);
    const source = at(this.gltf.nodes, index, 'nodes');
    const mesh = source.mesh === undefined ? undefined : this.meshes.read(source.mesh);
    const node = {
      transform: toTransform(source),
      mesh,
      skin: mesh && source.skin !== undefined ? this.readSkin(source.skin, mesh) : undefined,
      children: (source.children ?? []).map((child) => this.readNode(child)),
    };
    this.nodes.set(index, node);
    return node;
  }

  private readSkin(index: GltfIndex, mesh: AssetMesh): AssetSkin {
    const {joints, inverseBindMatrices} = at(this.gltf.skins, index, 'skins');
    if (mesh.primitives.some(({skinning}) => skinning && skinning.jointCount > joints.length)) {
      throw new Error(`a mesh refers to a joint that skins[${index}] does not have`);
    }
    let skin = this.skins.get(index);
    if (!skin) {
      skin = {joints: [], inverseBindMatrices: this.readMatrices(inverseBindMatrices, joints.length)};
      this.skins.set(index, skin);
    }
    return skin;
  }

  private readMatrices(accessor: GltfIndex | undefined, count: number): Matrix4[] {
    if (accessor === undefined) {
      return Array.from({length: count}, () => Matrix4.identity());
    }
    const values = this.accessors.read(accessor, 'MAT4');
    if (values.length < count * 16) {
      throw new Error('a skin has fewer inverse bind matrices than joints');
    }
    return Array.from({length: count}, (_, i) => toMatrix(values.subarray(i * 16, (i + 1) * 16)));
  }
}

export {SceneReader};
