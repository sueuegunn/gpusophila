import type {AssetAnimation, AssetChannel} from '../asset/AssetAnimation.ts';
import type {AssetNode} from '../asset/AssetPack.ts';
import type {AccessorReader} from './AccessorReader.ts';
import {at, type Gltf, type GltfAnimation, type GltfIndex} from './types.ts';

const PROPERTIES = {translation: 'position', rotation: 'rotation', scale: 'scale'} as const;

/** Takes the middle one of [in-tangent, value, out-tangent] of each keyframe */
const removeTangents = (values: Float64Array, components: number): Float64Array => {
  return values.filter((_, index) => Math.floor(index / components) % 3 === 1);
};

/** From x, y, z, w to the order of mathue, which has the real part first */
const toRotations = (values: Float64Array): Float32Array => {
  return Float32Array.from(values, (_, index) => values[index % 4 === 0 ? index + 3 : index - 1]);
};

class AnimationReader {
  private readonly gltf: Gltf;
  private readonly accessors: AccessorReader;
  private readonly nodes: ReadonlyMap<GltfIndex, AssetNode>;

  /** Receives the nodes that are drawn. Animations of others are ignored. */
  constructor(gltf: Gltf, accessors: AccessorReader, nodes: ReadonlyMap<GltfIndex, AssetNode>) {
    this.gltf = gltf;
    this.accessors = accessors;
    this.nodes = nodes;
  }

  /** Animations without a name are called `animation0` and so on, by their index */
  readAll(): Map<string, AssetAnimation> {
    const animations = new Map<string, AssetAnimation>();
    (this.gltf.animations ?? []).forEach((animation, index) => {
      const {name = `animation${index}`} = animation;
      // names may be the same in glTF
      animations.set(animations.has(name) ? `${name}#${index}` : name, this.create(animation));
    });
    return animations;
  }

  private create(animation: GltfAnimation): AssetAnimation {
    const channels = animation.channels.flatMap((_, index) => this.createChannel(animation, index) ?? []);
    return {channels, duration: channels.reduce((end, {times}) => Math.max(end, times[times.length - 1]), 0)};
  }

  private createChannel({channels, samplers}: GltfAnimation, index: number): AssetChannel | null {
    const {sampler: samplerIndex, target} = channels[index];
    const node = target.node === undefined ? undefined : this.nodes.get(target.node);
    if (!node || !(target.path in PROPERTIES)) {
      return null;
    }
    const property = PROPERTIES[target.path as keyof typeof PROPERTIES];
    const {input, output, interpolation} = at(samplers, samplerIndex, 'samplers');
    const times = Float32Array.from(this.accessors.read(input, 'SCALAR'));
    if (times.length === 0 || times.some((time, i) => i > 0 && time < times[i - 1])) {
      throw new Error('the keyframes of an animation are empty or not in order of time');
    }

    const [type, components] = property === 'rotation' ? ['VEC4', 4] as const : ['VEC3', 3] as const;
    const read = this.accessors.read(output, type);
    const values = interpolation === 'CUBICSPLINE' ? removeTangents(read, components) : read;
    if (values.length !== times.length * components) {
      throw new Error('an animation has different numbers of times and values');
    }
    return {
      node,
      property,
      times,
      values: property === 'rotation' ? toRotations(values) : Float32Array.from(values),
      isStep: interpolation === 'STEP',
    };
  }
}

export {AnimationReader};
