import {defineStruct} from './struct.ts';

/** Data of one individual, which a shader looks up by its instance index */
const InstanceStruct = defineStruct('Instance', {
  model: 'mat4x4f',
  normalMatrix: 'mat3x3f',
  baseColor: 'vec4f',
  alphaCutoff: 'f32',
});

export {InstanceStruct};
