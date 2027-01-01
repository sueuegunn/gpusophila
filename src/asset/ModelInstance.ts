import {Matrix4} from 'mathue';
import {fail} from '../log.ts';
import {applyChannel} from './AssetAnimation.ts';
import type {AssetNode, AssetPack, AssetPrimitive, AssetSkin} from './AssetPack.ts';
import {Transform} from './Transform.ts';

type NodePose = {
  readonly node: AssetNode;
  readonly transform: Transform;
  /** From the node to the model. Does not include the placement of the instance. */
  readonly matrix: Matrix4;
  readonly parent: NodePose | null;
};

type SkinPose = {
  readonly skin: AssetSkin;
  readonly joints: readonly NodePose[];
  /** Where a renderer wrote the bones for its current draw */
  boneChunk: number;
  firstBone: number;
};

type Renderable = {
  readonly primitive: AssetPrimitive;
  readonly pose: NodePose;
  /** If it exists, the joints decide where the vertices are, and `pose` does not */
  readonly skin: SkinPose | null;
};

// poses before a blend, reused by every instance to allocate nothing in the render loop
const previousPoses: Transform[] = [];

const createPoses = (roots: readonly AssetNode[]): Map<AssetNode, NodePose> => {
  const poses = new Map<AssetNode, NodePose>();
  const visit = (node: AssetNode, parent: NodePose | null): void => {
    const pose = {node, transform: node.transform.clone(), matrix: Matrix4.identity(), parent};
    poses.set(node, pose);
    node.children.forEach((child) => visit(child, pose));
  };
  roots.forEach((root) => visit(root, null));
  return poses;
};

const createSkins = (poses: ReadonlyMap<AssetNode, NodePose>): Map<AssetSkin, SkinPose> => {
  const skins = new Map<AssetSkin, SkinPose>();
  for (const {skin} of poses.keys()) {
    if (skin && !skins.has(skin)) {
      // the loader has checked that every joint is in the pack
      const joints = skin.joints.map((joint) => poses.get(joint)!);
      skins.set(skin, {skin, joints, boneChunk: 0, firstBone: 0});
    }
  }
  return skins;
};

/** One individual of a model: its own placement and pose, and references to the shared asset */
class ModelInstance {
  readonly pack: AssetPack;
  /** Placement in the world */
  readonly transform: Transform;

  /** Parents come before their children */
  private readonly poses: ReadonlyMap<AssetNode, NodePose>;
  /** The same as `poses`, because going through a Map allocates memory */
  private readonly poseList: readonly NodePose[];
  /** @internal */
  readonly skins: readonly SkinPose[];
  /** @internal Those that blend come last. The order is the same for every instance of a pack. */
  readonly renderables: readonly Renderable[];
  /** @internal Index of the first renderable that blends */
  readonly blendStart: number;

  /** @internal */
  constructor(pack: AssetPack) {
    this.pack = pack;
    this.transform = new Transform();
    this.poses = createPoses(pack.roots);
    this.poseList = [...this.poses.values()];
    const skins = createSkins(this.poses);
    this.skins = [...skins.values()];

    const renderables = this.poseList.flatMap((pose): Renderable[] => {
      const {mesh, skin} = pose.node;
      return (mesh?.primitives ?? []).map((primitive) => {
        return {primitive, pose, skin: skin && primitive.skinning ? skins.get(skin)! : null};
      });
    });
    const blends = ({primitive}: Renderable): boolean => primitive.material.alphaMode === 'blend';
    const solids = renderables.filter((renderable) => !blends(renderable));
    this.renderables = [...solids, ...renderables.filter(blends)];
    this.blendStart = solids.length;
  }

  /**
   * Takes the pose at a time of an animation. Nothing remains of the previous pose. \
   * The time does not loop by itself: pass `seconds % pack.getAnimationDuration(name)` to repeat.
   */
  applyAnimation(name: string, seconds: number): void {
    const {channels} = this.pack.getAnimation(name);
    if (!Number.isFinite(seconds)) {
      fail(`instance.applyAnimation(): seconds is ${seconds}. If it comes from \`%\`, the duration of the animation may be 0.`);
    }
    for (const {node, transform} of this.poseList) {
      transform.copy(node.transform);
    }
    for (const channel of channels) {
      applyChannel(channel, seconds, this.poses.get(channel.node)!.transform);
    }
  }

  /**
   * Moves the current pose toward the pose at a time of another animation. \
   * Weight 0 keeps the current pose, and 1 is the same as `applyAnimation()`.
   */
  blendAnimation(name: string, seconds: number, weight: number): void {
    if (!(weight >= 0 && weight <= 1)) {
      fail(`instance.blendAnimation(): weight is ${weight}, but it must be from 0 to 1. Limit it with Math.min() and Math.max().`);
    }
    const {poseList} = this;
    for (let i = previousPoses.length; i < poseList.length; i++) {
      previousPoses.push(new Transform());
    }
    for (let i = 0; i < poseList.length; i++) {
      previousPoses[i].copy(poseList[i].transform);
    }
    this.applyAnimation(name, seconds);
    for (let i = 0; i < poseList.length; i++) {
      const {transform} = poseList[i];
      transform.copy(previousPoses[i].mix(transform, weight));
    }
  }

  /** @internal */
  updatePose(): void {
    for (const {transform, matrix, parent} of this.poseList) {
      if (parent) {
        matrix.copy(parent.matrix);
      } else {
        matrix.setIdentity();
      }
      transform.multiplyTo(matrix);
    }
  }
}

export {ModelInstance};
export type {Renderable, SkinPose};
