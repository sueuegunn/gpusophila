import type {ModelInstance} from '../asset/ModelInstance.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import type {Pass} from '../gpu/Pass.ts';
import {ModelDrawer} from './ModelDrawer.ts';
import {createModelWgsl} from './modelWgsl.ts';

/**
 * Draws models with diffuse lighting. \
 * Consecutive instances of the same pack are drawn by one draw call for each primitive, \
 * so put them side by side in the array.
 */
class StandardRenderer {
  private readonly drawer: ModelDrawer;

  constructor(gpu: Gpu) {
    const module = gpu.device.createShaderModule({label: 'gpusophila standard', code: createModelWgsl()});
    this.drawer = new ModelDrawer(gpu, {name: 'standard', module});
  }

  /**
   * Draws the instances as they are at the time of this call. \
   * Materials that blend are drawn last, in the order of the array, so sort their instances from far to near. \
   * In a shadow pass, those that blend are not drawn.
   */
  draw(pass: Pass, instances: readonly ModelInstance[]): void {
    const encoder = this.drawer.begin(pass, instances);
    if (encoder) {
      this.drawer.draw(pass, encoder, instances);
    }
  }

  dispose(): void {
    this.drawer.dispose();
  }
}

export {StandardRenderer};
