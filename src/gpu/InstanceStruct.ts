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

/** When copies are drawn, the instance index has the record in its upper bits and the copy in these lower bits */
const COPY_BITS = 22;
const MAX_COPIES = 2 ** COPY_BITS;
/** As many records as the upper bits can tell apart */
const INSTANCES_PER_CHUNK = 2 ** (32 - COPY_BITS);

export {COPY_BITS, INSTANCES_PER_CHUNK, InstanceStruct, MAX_COPIES};
