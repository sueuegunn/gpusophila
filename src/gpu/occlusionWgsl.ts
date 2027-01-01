import {defineStruct} from './struct.ts';

const OcclusionStruct = defineStruct('Uniforms', {
  // the depth is reversed: 1 is near, and 0 is far
  viewProjection: 'mat4x4f',
  inverse: 'mat4x4f',
  // the same as that of a pass
  eye: 'vec4f',
  radius: 'f32',
  strength: 'f32',
});

const COMMON_WGSL = /* wgsl */`
${OcclusionStruct.wgsl}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var depthMap: texture_depth_2d;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

fn getSize() -> vec2i {
  return vec2i(textureDimensions(depthMap));
}

fn getDepth(pixel: vec2i) -> f32 {
  return textureLoad(depthMap, clamp(pixel, vec2i(0), getSize() - 1), 0);
}

/** Position in the world */
fn toPosition(pixel: vec2i, depth: f32) -> vec3f {
  let uv = (vec2f(pixel) + 0.5) / vec2f(getSize());
  let position = uniforms.inverse * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  return position.xyz / position.w;
}
`;

const SAMPLES = 12;

/** Looks around each place of the surface, and writes how open it is and its depth */
const OCCLUSION_WGSL = /* wgsl */`
${COMMON_WGSL}
/** Step along the surface to the next pixel. Of both sides, the closer one is more likely to be the same surface. */
fn getStep(position: vec3f, pixel: vec2i, direction: vec2i) -> vec3f {
  let before = pixel - direction;
  let after = pixel + direction;
  let back = position - toPosition(before, getDepth(before));
  let forward = toPosition(after, getDepth(after)) - position;
  let hasBack = all(before >= vec2i(0)) && getDepth(before) > 0.0;
  let hasForward = all(after < getSize()) && getDepth(after) > 0.0;
  if (!hasForward || (hasBack && dot(back, back) < dot(forward, forward))) {
    return back;
  }
  return forward;
}

fn toPixel(position: vec3f) -> vec2f {
  let clip = uniforms.viewProjection * vec4f(position, 1.0);
  return vec2f(clip.x / clip.w + 1.0, 1.0 - clip.y / clip.w) / 2.0 * vec2f(getSize());
}

@fragment
fn fragmentMain(@builtin(position) place: vec4f) -> @location(0) vec2f {
  let halfPixel = vec2i(place.xy);
  let pixel = halfPixel * 2;
  let depth = getDepth(pixel);
  // nothing was drawn here
  if (depth == 0.0) {
    return vec2f(1.0, 0.0);
  }

  let position = toPosition(pixel, depth);
  let toEye = normalize(uniforms.eye.xyz - position * uniforms.eye.w);
  var normal = normalize(cross(getStep(position, pixel, vec2i(0, 1)), getStep(position, pixel, vec2i(1, 0))));
  normal *= select(1.0, -1.0, dot(normal, toEye) < 0.0);

  // a disk that faces the camera, and is turned in 16 ways that the blur mixes
  let side = normalize(cross(toEye, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(toEye.y) > 0.9)));
  let up = cross(toEye, side);
  let turn = f32((halfPixel.x % 4) * 4 + (halfPixel.y * 7 + halfPixel.x * 2) % 4) / 16.0;

  var occlusion = 0.0;
  for (var i = 0; i < ${SAMPLES}; i++) {
    let angle = (turn + f32(i) * 0.381966) * 6.283185;
    let distance = uniforms.radius * sqrt((f32(i) + 0.5) / ${SAMPLES}.0);
    let other = vec2i(floor(toPixel(position + (side * cos(angle) + up * sin(angle)) * distance)));
    if (any(other < vec2i(0)) || any(other >= getSize())) {
      continue;
    }
    let otherDepth = getDepth(other);
    if (otherDepth == 0.0) {
      continue;
    }
    let offset = toPosition(other, otherDepth) - position;
    let ratio = length(offset) / uniforms.radius;
    // what is a little above the surface is only an error of the depth
    let height = max(dot(normal, offset) / uniforms.radius - 0.03, 0.0);
    occlusion += height / max(ratio, 0.05) * max(1.0 - ratio * ratio, 0.0);
  }
  return vec2f(max(1.0 - occlusion * 3.0 / ${SAMPLES}.0, 0.0), depth);
}
`;

/** Mixes the 16 turns, without mixing surfaces at different depths */
const BLUR_WGSL = /* wgsl */`
${COMMON_WGSL}
@group(0) @binding(2) var rawMap: texture_2d<f32>;

/** Change of the depth to the next pixel, on the same surface */
fn getSlope(depth: f32, pixel: vec2i, direction: vec2i) -> f32 {
  let back = depth - getDepth(pixel - direction);
  let forward = getDepth(pixel + direction) - depth;
  return select(forward, back, abs(back) < abs(forward));
}

@fragment
fn fragmentMain(@builtin(position) place: vec4f) -> @location(0) vec4f {
  let pixel = vec2i(place.xy);
  let depth = getDepth(pixel);
  if (depth == 0.0) {
    return vec4f(1.0);
  }
  // the depth of a flat surface changes at a constant rate on the screen
  let slope = vec2f(getSlope(depth, pixel, vec2i(1, 0)), getSlope(depth, pixel, vec2i(0, 1)));
  let worldPerDepth = length(toPosition(pixel, depth) - toPosition(pixel, depth * 0.99)) / (depth * 0.01);
  let last = vec2i(textureDimensions(rawMap)) - 1;
  let center = pixel / 2;

  var sum = 0.0;
  var weights = 0.0;
  for (var y = -2; y < 2; y++) {
    for (var x = -2; x < 2; x++) {
      let other = clamp(center + vec2i(x, y), vec2i(0), last);
      let raw = textureLoad(rawMap, other, 0).rg;
      let expected = depth + dot(slope, vec2f(other * 2 - pixel));
      let weight = max(1.0 - abs(raw.g - expected) * worldPerDepth / (uniforms.radius * 0.1), 0.001);
      sum += raw.r * weight;
      weights += weight;
    }
  }
  return vec4f(pow(max(sum / weights, 0.001), uniforms.strength));
}
`;

export {BLUR_WGSL, OCCLUSION_WGSL, OcclusionStruct};
