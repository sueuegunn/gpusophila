import {PASS_WGSL} from '../gpu/commonWgsl.ts';
import {InstanceStruct} from '../gpu/InstanceStruct.ts';

const STANDARD_WGSL = /* wgsl */`
${PASS_WGSL}
${InstanceStruct.wgsl}
@group(1) @binding(0) var<storage, read> instances: array<Instance>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) @interpolate(flat) instanceIndex: u32,
}

@vertex
fn vertexMain(
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
) -> VertexOutput {
  let instance = instances[instanceIndex];
  var output: VertexOutput;
  output.position = pass_.viewProjection * instance.model * vec4f(position, 1.0);
  output.normal = instance.normalMatrix * normal;
  output.instanceIndex = instanceIndex;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let baseColor = instances[input.instanceIndex].baseColor;
  let diffuse = max(dot(normalize(input.normal), -pass_.lightDirection.xyz), 0.0);
  let light = pass_.ambient.rgb + pass_.lightColor.rgb * diffuse;
  return encodeOutput(vec4f(baseColor.rgb * light, 1.0));
}
`;

export {STANDARD_WGSL};
