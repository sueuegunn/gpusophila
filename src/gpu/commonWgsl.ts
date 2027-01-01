import type {ColorMode} from './colorMode.ts';
import {PassStruct} from './Pass.ts';

/** Bindings of the pass and the conversion of the output color */
const PASS_WGSL = /* wgsl */`
${PassStruct.wgsl}
@group(0) @binding(0) var<uniform> pass_: PassUniforms;

override ENCODES_OUTPUT: bool = false;

// must be applied to every color that a fragment shader returns
fn encodeOutput(color: vec4f) -> vec4f {
  if (!ENCODES_OUTPUT) {
    return color;
  }
  let low = color.rgb * 12.92;
  let high = 1.055 * pow(max(color.rgb, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
  return vec4f(select(high, low, color.rgb <= vec3f(0.0031308)), color.a);
}
`;

const getFragmentConstants = (mode: ColorMode): Record<string, number> => {
  return {ENCODES_OUTPUT: mode === 'srgbBlend' ? 1 : 0};
};

export {PASS_WGSL, getFragmentConstants};
