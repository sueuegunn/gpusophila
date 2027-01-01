import {linearToSrgb, type Color} from '../Color.ts';

/**
 * - `linear`: lighting and blending are both calculated in linear color space
 * - `srgbBlend`: lighting is in linear, and blending is in sRGB like CSS
 * - `srgb`: everything is calculated in sRGB without conversion
 */
type ColorMode = 'linear' | 'srgbBlend' | 'srgb';

/** Writes rgba as the numbers that shaders of the mode calculate with */
const writeColor = (out: Float32Array, offset: number, color: Color, mode: ColorMode, scale = 1): void => {
  const {r, g, b, a} = color;
  const isSrgb = mode === 'srgb';
  out[offset] = (isSrgb ? linearToSrgb(r) : r) * scale;
  out[offset + 1] = (isSrgb ? linearToSrgb(g) : g) * scale;
  out[offset + 2] = (isSrgb ? linearToSrgb(b) : b) * scale;
  out[offset + 3] = a;
};

/** The numbers to write to a color attachment of the mode */
const toAttachmentColor = ({r, g, b, a}: Color, mode: ColorMode): GPUColorDict => {
  // the GPU encodes the output only in linear mode
  return mode === 'linear' ? {r, g, b, a} : {r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b), a};
};

export {toAttachmentColor, writeColor};
export type {ColorMode};
