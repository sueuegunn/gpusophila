import {Matrix4} from 'mathue';
import type {ModelInstance} from '../asset/ModelInstance.ts';
import type {FrameArena} from '../gpu/FrameArena.ts';

const MATRIX_FLOATS = 16;

// reused by every draw, to allocate nothing in the render loop
const bone = Matrix4.identity();

/**
 * Writes the matrices that move vertices from the bind pose to the current pose, inside the model. \
 * The primitives of an instance share them.
 */
const writeBones = (arena: FrameArena, {skins}: ModelInstance): void => {
  for (const pose of skins) {
    const {joints, skin: {inverseBindMatrices}} = pose;
    pose.firstBone = arena.allocate(joints.length);
    pose.boneChunk = arena.chunkIndex;
    const {data} = arena;
    for (let i = 0; i < joints.length; i++) {
      bone.copy(joints[i].matrix).multiply(inverseBindMatrices[i]);
      data.set(bone.elements, (pose.firstBone + i) * MATRIX_FLOATS);
    }
  }
};

export {writeBones};
