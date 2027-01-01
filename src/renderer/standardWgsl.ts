import {PASS_WGSL} from '../gpu/commonWgsl.ts';
import {InstanceStruct} from '../gpu/InstanceStruct.ts';

const STANDARD_WGSL = /* wgsl */`
${PASS_WGSL}
${InstanceStruct.wgsl}
@group(1) @binding(0) var<storage, read> instances: array<Instance>;

@group(2) @binding(0) var baseColorTexture: texture_2d<f32>;
@group(2) @binding(1) var baseColorSampler: sampler;

override IS_OPAQUE: bool = true;
override IS_MASK: bool = false;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) instanceIndex: u32,
}

@vertex
fn vertexMain(
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
) -> VertexOutput {
  let instance = instances[instanceIndex];
  var output: VertexOutput;
  output.position = pass_.viewProjection * instance.model * vec4f(position, 1.0);
  output.normal = instance.normalMatrix * normal;
  output.uv = uv;
  output.instanceIndex = instanceIndex;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {
  let baseColor = instances[input.instanceIndex].baseColor * textureSample(baseColorTexture, baseColorSampler, input.uv);
  if (IS_MASK && baseColor.a < instances[input.instanceIndex].alphaCutoff) {
    discard;
  }

  // the back of a double-sided surface is lit from its own side
  let normal = normalize(input.normal) * select(-1.0, 1.0, isFront);
  let diffuse = max(dot(normal, -pass_.lightDirection.xyz), 0.0);
  let light = pass_.ambient.rgb + pass_.lightColor.rgb * diffuse;
  let alpha = select(1.0, baseColor.a, !IS_OPAQUE && !IS_MASK);
  return encodeOutput(vec4f(baseColor.rgb * light, alpha));
}
`;

export {STANDARD_WGSL};
