import {fail} from './log.ts';

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const srgbToLinear = (value: number): number => {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const linearToSrgb = (value: number): number => {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
};

/**
 * Immutable color, stored in linear color space. \
 * The name of each factory tells which scale its arguments are on.
 */
class Color {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;

  private constructor(r: number, g: number, b: number, a: number) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }

  /**
   * Creates a color from values proportional to the amount of light. \
   * 0.5 looks brighter than `#808080` of CSS. Use `fromHex()` for the same color as CSS.
   */
  static linear(r: number, g: number, b: number, a = 1): Color {
    return new Color(r, g, b, a);
  }

  /**
   * Creates the same color as CSS
   * @param hex `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`
   */
  static fromHex(hex: string): Color {
    if (!HEX_PATTERN.test(hex)) {
      fail(`Color.fromHex(): '${hex}' is not a hex color. Write it like '#0f766e'.`);
    }
    const digits = hex.slice(1);
    const full = digits.length <= 4 ? digits.replace(/./g, '$&$&') : digits;
    const channel = (index: number): number => parseInt(full.slice(index * 2, index * 2 + 2), 16) / 255;
    const alpha = full.length === 8 ? channel(3) : 1;
    return new Color(srgbToLinear(channel(0)), srgbToLinear(channel(1)), srgbToLinear(channel(2)), alpha);
  }
}

export {Color, linearToSrgb};
