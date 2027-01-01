import type {Quaternion, Vector3} from 'mathue';
import type {AssetNode} from './AssetPack.ts';
import type {Transform} from './Transform.ts';

/** Changes one property of one node */
type AssetChannel = {
  readonly node: AssetNode;
  readonly property: 'position' | 'rotation' | 'scale';
  /** Seconds of each keyframe, in ascending order */
  readonly times: Float32Array;
  /** 3 floats for each keyframe, or 4 in the order of mathue for a rotation */
  readonly values: Float32Array;
  /** Keeps the value until the next keyframe, instead of moving toward it */
  readonly isStep: boolean;
};

type AssetAnimation = {
  /** Seconds of the last keyframe */
  readonly duration: number;
  readonly channels: readonly AssetChannel[];
};

/** Returns the index of the last keyframe that is not after the time, or 0 */
const findKeyframe = (times: Float32Array, seconds: number): number => {
  let low = 0;
  let high = times.length;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (times[middle] <= seconds) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
};

/**
 * Spherical interpolation between a keyframe and the next one. \
 * Quaternion.slerp() is not used, because passing it a fraction allocates memory for each call.
 */
const writeRotation = (out: Quaternion, {times, values}: AssetChannel, index: number, seconds: number): void => {
  const from = index * 4;
  const to = from + 4;
  const t = (seconds - times[index]) / (times[index + 1] - times[index]);
  const dot =
    values[from] * values[to] + values[from + 1] * values[to + 1] +
    values[from + 2] * values[to + 2] + values[from + 3] * values[to + 3];
  // q and -q are the same rotation, so take the nearer one
  const direction = dot < 0 ? -1 : 1;
  const angle = Math.acos(Math.min(dot * direction, 1));
  const sine = Math.sin(angle);
  // almost the same rotations, which would divide by 0
  const isNear = sine < 1e-4;
  const fromWeight = isNear ? 1 - t : Math.sin((1 - t) * angle) / sine;
  const toWeight = (isNear ? t : Math.sin(t * angle) / sine) * direction;
  const {elements} = out;
  for (let i = 0; i < 4; i++) {
    elements[i] = values[from + i] * fromWeight + values[to + i] * toWeight;
  }
};

const writeVector = (out: Vector3, {times, values}: AssetChannel, index: number, seconds: number): void => {
  const from = index * 3;
  const t = (seconds - times[index]) / (times[index + 1] - times[index]);
  const {elements} = out;
  for (let i = 0; i < 3; i++) {
    elements[i] = values[from + i] + (values[from + 3 + i] - values[from + i]) * t;
  }
};

const writeKeyframe = (out: number[], values: Float32Array, index: number): void => {
  for (let i = 0; i < out.length; i++) {
    out[i] = values[index * out.length + i];
  }
};

/** Writes the value at the time. Before the first keyframe and after the last one, it does not change. */
const applyChannel = (channel: AssetChannel, seconds: number, transform: Transform): void => {
  const {property, times, values, isStep} = channel;
  const index = findKeyframe(times, seconds);
  if (isStep || index + 1 >= times.length || seconds <= times[index]) {
    writeKeyframe(transform[property].elements, values, index);
  } else if (property === 'rotation') {
    writeRotation(transform.rotation, channel, index, seconds);
  } else {
    writeVector(transform[property], channel, index, seconds);
  }
};

export {applyChannel};
export type {AssetAnimation, AssetChannel};
