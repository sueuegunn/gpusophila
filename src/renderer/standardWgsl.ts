import {PASS_WGSL} from '../gpu/commonWgsl.ts';
import {InstanceStruct} from '../gpu/InstanceStruct.ts';

const STANDARD_WGSL = /* wgsl */`
${PASS_WGSL}
${InstanceStruct.wgsl}
@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> bones: array<mat4x4f>;

@group(2) @binding(0) var baseColorTexture: texture_2d<f32>;
@group(2) @binding(1) var baseColorSampler: sampler;

override IS_OPAQUE: bool = true;
override IS_MASK: bool = false;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) instanceIndex: u32,
  @location(3) worldPosition: vec3f,
}

struct VertexInput {
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
}

fn place(position: vec3f, normal: vec3f, uv: vec2f, instanceIndex: u32) -> VertexOutput {
  let instance = instances[instanceIndex];
  var output: VertexOutput;
  let worldPosition = instance.model * vec4f(position, 1.0);
  output.worldPosition = worldPosition.xyz;
  output.position = pass_.viewProjection * worldPosition;
  output.normal = instance.normalMatrix * normal;
  output.uv = uv;
  output.instanceIndex = instanceIndex;
  return output;
}

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
  return place(input.position, input.normal, input.uv, input.instanceIndex);
}

/** Inverse transpose, which keeps a normal perpendicular to its surface even if the scale is not uniform */
fn transformNormal(m: mat4x4f, normal: vec3f) -> vec3f {
  let a = m[0].xyz;
  let b = m[1].xyz;
  let c = m[2].xyz;
  // its length does not matter, so only the sign of the determinant is used
  return mat3x3f(cross(b, c), cross(c, a), cross(a, b)) * normal * sign(dot(a, cross(b, c)));
}

@vertex
fn skinnedVertexMain(input: VertexInput, @location(3) joints: vec4f, @location(4) weights: vec4f) -> VertexOutput {
  let index = vec4u(joints) + u32(instances[input.instanceIndex].firstBone);
  let bone = bones[index.x] * weights.x + bones[index.y] * weights.y + bones[index.z] * weights.z + bones[index.w] * weights.w;
  return place((bone * vec4f(input.position, 1.0)).xyz, transformNormal(bone, input.normal), input.uv, input.instanceIndex);
}

/** Discards what a mask cuts out */
fn getBaseColor(input: VertexOutput) -> vec4f {
  let baseColor = instances[input.instanceIndex].baseColor * textureSample(baseColorTexture, baseColorSampler, input.uv);
  if (IS_MASK && baseColor.a < instances[input.instanceIndex].alphaCutoff) {
    discard;
  }
  return baseColor;
}

@fragment
fn shadowFragmentMain(input: VertexOutput) {
  _ = getBaseColor(input);
}

@fragment
fn fragmentMain(input: VertexOutput, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {
  let baseColor = getBaseColor(input);

  // the back of a double-sided surface is lit from its own side
  let normal = normalize(input.normal) * select(-1.0, 1.0, isFront);
  let light = pass_.ambient.rgb + getSunlight(input.worldPosition, normal);
  let alpha = select(1.0, baseColor.a, !IS_OPAQUE && !IS_MASK);
  return encodeOutput(vec4f(baseColor.rgb * light, alpha));
}
`;

export {STANDARD_WGSL};
