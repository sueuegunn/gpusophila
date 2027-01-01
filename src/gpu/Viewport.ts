import {fail} from '../log.ts';

/** Region of a target, in ratios from 0 to 1. The origin is the top left. */
type Viewport = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

type PixelRect = Viewport;

// allows for rounding errors, such as 0.1 + 0.9
const TOLERANCE = 1e-6;

/** Rounds the edges, not the lengths, so that adjacent regions have neither gap nor overlap */
const toPixelRect = ({x, y, width, height}: Viewport, targetWidth: number, targetHeight: number): PixelRect => {
  const isInside =
    x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= 1 + TOLERANCE && y + height <= 1 + TOLERANCE;
  if (!isInside) {
    fail(`beginPass(): viewport {x: ${x}, y: ${y}, width: ${width}, height: ${height}} is not inside the target. Use ratios from 0 to 1, not pixels.`);
  }
  const left = Math.round(x * targetWidth);
  const top = Math.round(y * targetHeight);
  const right = Math.min(targetWidth, Math.round((x + width) * targetWidth));
  const bottom = Math.min(targetHeight, Math.round((y + height) * targetHeight));
  return {x: left, y: top, width: right - left, height: bottom - top};
};

export {toPixelRect};
export type {PixelRect, Viewport};
