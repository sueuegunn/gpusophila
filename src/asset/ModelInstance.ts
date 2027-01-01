import {Matrix4} from 'mathue';
import type {AssetNode, AssetPack, AssetPrimitive} from './AssetPack.ts';
import {Transform} from './Transform.ts';

type NodePose = {
  readonly transform: Transform;
  /** From the node to the model. Does not include the placement of the instance. */
  readonly matrix: Matrix4;
  readonly parent: NodePose | null;
};

type Renderable = {
  readonly primitive: AssetPrimitive;
  readonly pose: NodePose;
};

/** One individual of a model: its own placement and pose, and references to the shared asset */
class ModelInstance {
  readonly pack: AssetPack;
  /** Placement in the world */
  readonly transform: Transform;

  /** Parents come before their children */
  private readonly poses: NodePose[];
  /** @internal Those that blend come last. The order is the same for every instance of a pack. */
  readonly renderables: readonly Renderable[];
  /** @internal Index of the first renderable that blends */
  readonly blendStart: number;

  /** @internal */
  constructor(pack: AssetPack) {
    this.pack = pack;
    this.transform = new Transform();

    const poses: NodePose[] = [];
    const renderables: Renderable[] = [];
    const visit = (node: AssetNode, parent: NodePose | null): void => {
      const pose = {transform: node.transform.clone(), matrix: Matrix4.identity(), parent};
      poses.push(pose);
      for (const primitive of node.mesh?.primitives ?? []) {
        renderables.push({primitive, pose});
      }
      for (const child of node.children) {
        visit(child, pose);
      }
    };
    for (const root of pack.roots) {
      visit(root, null);
    }
    this.poses = poses;
    const blends = ({primitive}: Renderable): boolean => primitive.material.alphaMode === 'blend';
    const solids = renderables.filter((renderable) => !blends(renderable));
    this.renderables = [...solids, ...renderables.filter(blends)];
    this.blendStart = solids.length;
  }

  /** @internal */
  updatePose(): void {
    for (const {transform, matrix, parent} of this.poses) {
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
export type {Renderable};
