import type {ColorMode} from './colorMode.ts';
import {PassStruct} from './Pass.ts';

/** What every renderer shares: the bindings of the pass, the light with its shadows, and the conversion of the output color */
const PASS_WGSL = /* wgsl */`
${PassStruct.wgsl}
@group(0) @binding(0) var<uniform> gs_internal_pass: gs_internal_Pass;
@group(0) @binding(1) var gs_internal_shadowMap: texture_depth_2d;
@group(0) @binding(2) var gs_internal_shadowSampler: sampler_comparison;
@group(0) @binding(3) var gs_internal_occlusionMap: texture_2d<f32>;

// How much of the ambient light reaches the pixel. A solid surface must set this with gs_internal_readOcclusion().
var<private> gs_internal_openness: f32 = 1.0;

fn gs_internal_readOcclusion(pixel: vec2u) -> f32 {
  if (gs_internal_pass.hasOcclusion == 0.0) {
    return 1.0;
  }
  return textureLoad(gs_internal_occlusionMap, pixel, 0).r;
}

fn gs_internal_getAmbient() -> vec3f {
  return gs_internal_pass.ambient.rgb * gs_internal_openness;
}

// Length of a pixel of the screen on the surface, in the world
var<private> gs_internal_pixelLength: f32 = 0.0;

// A fragment shader must call this before it gets the sunlight, outside of any branch
fn gs_internal_measurePixel(position: vec3f) {
  gs_internal_pixelLength = length(dpdx(position)) + length(dpdy(position));
}

// How much of the sun reaches a point of the world, from 0 to 1
fn gs_internal_getVisibility(position: vec3f, normal: vec3f) -> f32 {
  if (gs_internal_pass.shadowSize == 0.0) {
    return 1.0;
  }
  // A pixel of the shadow map covers a slope with one depth, which would put stripes of shadow on the surface.
  // So look from above the surface, by as much as the blur below reaches, diagonally and with the pixel next to it.
  let reach = gs_internal_pass.shadowReach;
  let toSun = -gs_internal_pass.lightDirection.xyz;
  let slope = length(cross(normal, toSun));
  // Where two surfaces meet, the center of the pixel may be on the part of one that the other hides, which is in a shadow.
  // So also move toward the sun by the length of some pixels of the screen, which brings it out.
  let lifted = position + (normal * 1.5 * (reach + 1.0) * slope + toSun * 0.5) * gs_internal_pass.shadowPixelLength
    + toSun * 2.0 * gs_internal_pixelLength;
  let clip = gs_internal_pass.shadowViewProjection * vec4f(lifted, 1.0);
  let uv = vec2f(clip.x + 1.0, 1.0 - clip.y) / 2.0;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || clip.z < 0.0 || clip.z > 1.0) {
    return 1.0;
  }

  var visibility = 0.0;
  for (var y = -reach; y <= reach; y += 1.0) {
    for (var x = -reach; x <= reach; x += 1.0) {
      visibility += textureSampleCompareLevel(gs_internal_shadowMap, gs_internal_shadowSampler, uv + vec2f(x, y) / gs_internal_pass.shadowSize, clip.z);
    }
  }
  let width = reach * 2.0 + 1.0;
  return visibility / (width * width);
}

// Light of the sun on a matte surface. The normal must have a length of 1.
fn gs_internal_getSunlight(position: vec3f, normal: vec3f) -> vec3f {
  let diffuse = dot(normal, -gs_internal_pass.lightDirection.xyz);
  if (diffuse <= 0.0) {
    return vec3f(0.0);
  }
  return gs_internal_pass.lightColor.rgb * diffuse * gs_internal_getVisibility(position, normal);
}

override gs_internal_ENCODES_OUTPUT: bool = false;

// must be applied to every color that a fragment shader returns
fn gs_internal_encodeOutput(color: vec4f) -> vec4f {
  if (!gs_internal_ENCODES_OUTPUT) {
    return color;
  }
  let low = color.rgb * 12.92;
  let high = 1.055 * pow(max(color.rgb, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
  return vec4f(select(high, low, color.rgb <= vec3f(0.0031308)), color.a);
}
`;

/** What `shade()` of a user returns */
const OUTPUT_WGSL = /* wgsl */`
struct gs_Output {
  color: vec4f,
}
`;

const getFragmentConstants = (mode: ColorMode): Record<string, number> => {
  return {gs_internal_ENCODES_OUTPUT: mode === 'srgbBlend' ? 1 : 0};
};

export {OUTPUT_WGSL, PASS_WGSL, getFragmentConstants};
