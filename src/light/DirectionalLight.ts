import type {Vector3} from 'mathue';
import type {Color} from '../Color.ts';

type DirectionalLightOptions = {
  /** Direction in which the light travels */
  readonly direction: Vector3;
  readonly color: Color;
  /** 0 means no light reaches the objects, so only the ambient light remains. 1 by default. */
  readonly intensity?: number;
};

/** Light from one direction, like the sun */
class DirectionalLight {
  readonly direction: Vector3;
  color: Color;
  intensity: number;

  constructor({direction, color, intensity = 1}: DirectionalLightOptions) {
    this.direction = direction.clone();
    this.color = color;
    this.intensity = intensity;
  }
}

export {DirectionalLight};
export type {DirectionalLightOptions};
