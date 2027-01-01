import {defineStruct} from './struct.ts';

/** Data of one individual, which a shader looks up by its instance index */
const InstanceStruct = defineStruct('gs_internal_Instance', {
  model: 'mat4x4f',
  normalMatrix: 'mat3x3f',
  baseColor: 'vec4f',
  alphaCutoff: 'f32',
  // a whole number, but all the data is written as floats
  firstBone: 'f32',
});

export {InstanceStruct};
