import {PASS_WGSL} from '../gpu/commonWgsl.ts';
import {FORMATS, type FramebufferTextures} from '../gpu/Framebuffer.ts';
import {COPY_BITS, InstanceStruct, MAX_COPIES} from '../gpu/InstanceStruct.ts';

type ModelShader = {
  /** Declares the uniforms and the buffers of the user */
  readonly inputs?: string;
  /** Whether the code of the user has `moveVertex()` */
  readonly hasVertex?: boolean;
  /** Whether the code of the user has `shade()`, or `write()` if there is a target */
  readonly hasFragment?: boolean;
  /** What the code of the user writes instead of a color */
  readonly target?: FramebufferTextures | undefined;
};

// Names that begin with gs_ are public, and listed in docs/guide.md. Their meaning must not change.
// Everything else here must begin with gs_internal_, so that it never conflicts with names of the user.
const PUBLIC_WGSL = /* wgsl */`
struct gs_Vertex {
  position: vec3f,
  normal: vec3f,
  uv: vec2f,
  modelPosition: vec3f,
  copyIndex: u32,
}

struct gs_Surface {
  position: vec3f,
  normal: vec3f,
  uv: vec2f,
  color: vec4f,
  copyIndex: u32,
  depth: f32,
  screenUv: vec2f,
  pixel: vec2u,
}

struct gs_Output {
  color: vec4f,
}

fn gs_getAmbient() -> vec3f {
  return gs_internal_getAmbient();
}

fn gs_getSunlight(surface: gs_Surface) -> vec3f {
  return gs_internal_getSunlight(surface.position, surface.normal);
}

fn gs_getLight(surface: gs_Surface) -> vec3f {
  return gs_getAmbient() + gs_getSunlight(surface);
}

fn gs_getViewDirection(position: vec3f) -> vec3f {
  let eye = gs_internal_pass.eye;
  return normalize(eye.xyz - position * eye.w);
}

fn gs_createOutput(surface: gs_Surface) -> gs_Output {
  var output: gs_Output;
  output.color = vec4f(surface.color.rgb * gs_getLight(surface), surface.color.a);
  return output;
}
`;

const INPUT_WGSL = /* wgsl */`
${InstanceStruct.wgsl}
@group(1) @binding(0) var<storage, read> gs_internal_instances: array<gs_internal_Instance>;
@group(1) @binding(1) var<storage, read> gs_internal_bones: array<mat4x4f>;

@group(2) @binding(0) var gs_internal_baseColorTexture: texture_2d<f32>;
@group(2) @binding(1) var gs_internal_baseColorSampler: sampler;

override gs_internal_IS_OPAQUE: bool = true;
override gs_internal_IS_MASK: bool = false;
override gs_internal_HAS_COPIES: bool = false;
// whether the depth is 1 at near
override gs_internal_IS_REVERSED: bool = false;

fn gs_internal_getInstance(instanceIndex: u32) -> gs_internal_Instance {
  return gs_internal_instances[select(instanceIndex, instanceIndex >> ${COPY_BITS}u, gs_internal_HAS_COPIES)];
}

fn gs_internal_getCopyIndex(instanceIndex: u32) -> u32 {
  return select(0u, instanceIndex & ${MAX_COPIES - 1}u, gs_internal_HAS_COPIES);
}

struct gs_internal_VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) instanceIndex: u32,
  @location(3) worldPosition: vec3f,
}

struct gs_internal_VertexInput {
  @builtin(instance_index) instanceIndex: u32,
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
}
`;

const createVertexWgsl = (hasHook: boolean): string => /* wgsl */`
fn gs_internal_place(position: vec3f, normal: vec3f, uv: vec2f, instanceIndex: u32) -> gs_internal_VertexOutput {
  let instance = gs_internal_getInstance(instanceIndex);
  var vertex: gs_Vertex;
  vertex.position = (instance.model * vec4f(position, 1.0)).xyz;
  vertex.normal = instance.normalMatrix * normal;
  vertex.uv = uv;
  vertex.modelPosition = position;
  vertex.copyIndex = gs_internal_getCopyIndex(instanceIndex);
  ${hasHook ? 'vertex.normal = normalize(vertex.normal);\n  vertex = moveVertex(vertex);' : ''}

  var output: gs_internal_VertexOutput;
  output.worldPosition = vertex.position;
  output.position = gs_internal_pass.viewProjection * vec4f(vertex.position, 1.0);
  output.normal = vertex.normal;
  output.uv = vertex.uv;
  output.instanceIndex = instanceIndex;
  return output;
}

@vertex
fn gs_internal_vertexMain(input: gs_internal_VertexInput) -> gs_internal_VertexOutput {
  return gs_internal_place(input.position, input.normal, input.uv, input.instanceIndex);
}

// Inverse transpose, which keeps a normal perpendicular to its surface even if the scale is not uniform
fn gs_internal_transformNormal(m: mat4x4f, normal: vec3f) -> vec3f {
  let a = m[0].xyz;
  let b = m[1].xyz;
  let c = m[2].xyz;
  // its length does not matter, so only the sign of the determinant is used
  return mat3x3f(cross(b, c), cross(c, a), cross(a, b)) * normal * sign(dot(a, cross(b, c)));
}

@vertex
fn gs_internal_skinnedVertexMain(
  input: gs_internal_VertexInput,
  @location(3) joints: vec4f,
  @location(4) weights: vec4f,
) -> gs_internal_VertexOutput {
  let index = vec4u(joints) + u32(gs_internal_getInstance(input.instanceIndex).firstBone);
  let bone =
    gs_internal_bones[index.x] * weights.x + gs_internal_bones[index.y] * weights.y +
    gs_internal_bones[index.z] * weights.z + gs_internal_bones[index.w] * weights.w;
  let position = (bone * vec4f(input.position, 1.0)).xyz;
  return gs_internal_place(position, gs_internal_transformNormal(bone, input.normal), input.uv, input.instanceIndex);
}
`;

const SURFACE_WGSL = /* wgsl */`
fn gs_internal_getSurface(input: gs_internal_VertexOutput, isFront: bool) -> gs_Surface {
  gs_internal_measurePixel(input.worldPosition);
  var surface: gs_Surface;
  surface.position = input.worldPosition;
  // the back of a double-sided surface is lit from its own side
  surface.normal = normalize(input.normal) * select(-1.0, 1.0, isFront);
  surface.uv = input.uv;
  surface.copyIndex = gs_internal_getCopyIndex(input.instanceIndex);
  surface.color = gs_internal_getInstance(input.instanceIndex).baseColor * textureSample(gs_internal_baseColorTexture, gs_internal_baseColorSampler, input.uv);

  // in a fragment shader, the position is in pixels and its z is the depth
  surface.depth = select(input.position.z, 1.0 - input.position.z, gs_internal_IS_REVERSED);
  surface.screenUv = input.position.xy / gs_internal_pass.targetSize;
  surface.pixel = vec2u(input.position.xy);
  return surface;
}

fn gs_internal_isCut(input: gs_internal_VertexOutput, alpha: f32) -> bool {
  return gs_internal_IS_MASK && alpha < gs_internal_getInstance(input.instanceIndex).alphaCutoff;
}
`;

const createFragmentWgsl = (hasHook: boolean): string => /* wgsl */`
// Discards what a mask cuts out
fn gs_internal_getColor(input: gs_internal_VertexOutput, isFront: bool) -> vec4f {
  // the occlusion is that of the solid surface behind what is transparent
  if (gs_internal_IS_OPAQUE || gs_internal_IS_MASK) {
    gs_internal_openness = gs_internal_readOcclusion(vec2u(input.position.xy));
  }
  let output = ${hasHook ? 'shade' : 'gs_createOutput'}(gs_internal_getSurface(input, isFront));
  if (gs_internal_isCut(input, output.color.a)) {
    discard;
  }
  return output.color;
}

@fragment
fn gs_internal_shadowFragmentMain(input: gs_internal_VertexOutput, @builtin(front_facing) isFront: bool) {
  _ = gs_internal_getColor(input, isFront);
}

@fragment
fn gs_internal_fragmentMain(input: gs_internal_VertexOutput, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {
  let color = gs_internal_getColor(input, isFront);
  let alpha = select(1.0, color.a, !gs_internal_IS_OPAQUE && !gs_internal_IS_MASK);
  return gs_internal_encodeOutput(vec4f(color.rgb, alpha));
}
`;

/** Writes what the user decides to the textures of a framebuffer */
const createWriteWgsl = (target: FramebufferTextures): string => {
  const entries = Object.entries(target).map(([name, format]) => ({name, type: FORMATS[format].type}));
  return /* wgsl */`
struct gs_Texels {
${entries.map(({name, type}) => `  ${name}: ${type},`).join('\n')}
}

struct gs_internal_Targets {
${entries.map(({type}, index) => `  @location(${index}) target${index}: ${type},`).join('\n')}
}

@fragment
fn gs_internal_writeMain(input: gs_internal_VertexOutput, @builtin(front_facing) isFront: bool) -> gs_internal_Targets {
  let surface = gs_internal_getSurface(input, isFront);
  if (gs_internal_isCut(input, surface.color.a)) {
    discard;
  }
  let texels = write(surface);
  return gs_internal_Targets(${entries.map(({name}) => `texels.${name}`).join(', ')});
}
`;
};

/** Code that draws models, which comes after the code of the user */
const createModelWgsl = ({inputs = '', hasVertex = false, hasFragment = false, target}: ModelShader = {}): string => [
  inputs,
  PASS_WGSL,
  PUBLIC_WGSL,
  INPUT_WGSL,
  createVertexWgsl(hasVertex),
  SURFACE_WGSL,
  target ? createWriteWgsl(target) : createFragmentWgsl(hasFragment),
].join('\n');

export {createModelWgsl};
