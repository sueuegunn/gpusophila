import type {FrameArena} from './FrameArena.ts';
import {PassStruct} from './Pass.ts';
import {SHADOW_FORMAT, type ShadowMap} from './ShadowMap.ts';

const LABEL = 'gpusophila pass';

const createLayout = (device: GPUDevice): GPUBindGroupLayout => {
  const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  return device.createBindGroupLayout({
    label: LABEL,
    entries: [
      {binding: 0, visibility, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: PassStruct.byteSize}},
      {binding: 1, visibility, texture: {sampleType: 'depth'}},
      {binding: 2, visibility, sampler: {type: 'comparison'}},
    ],
  });
};

/** Bind group 0, which every renderer shares: the camera, the light and the shadows of a pass */
class PassBindGroups {
  readonly layout: GPUBindGroupLayout;
  private readonly device: GPUDevice;
  private readonly passes: FrameArena;
  private readonly sampler: GPUSampler;
  /** Fills the place of the shadow map in a pass that has none. It is never read. */
  private readonly empty: GPUTexture;
  private readonly emptyView: GPUTextureView;
  /** shadow map -> index of a chunk -> bind group */
  private readonly bindGroups: WeakMap<GPUTextureView, GPUBindGroup[]>;

  constructor(device: GPUDevice, passes: FrameArena) {
    this.device = device;
    this.passes = passes;
    this.layout = createLayout(device);
    this.sampler = device.createSampler({label: LABEL, compare: 'less-equal', magFilter: 'linear', minFilter: 'linear'});
    this.empty = device.createTexture({
      label: 'gpusophila empty shadow map',
      size: {width: 1, height: 1},
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.emptyView = this.empty.createView();
    this.bindGroups = new WeakMap();
  }

  get(chunkIndex: number, shadowMap: ShadowMap | null): GPUBindGroup {
    const view = shadowMap?.textureView ?? this.emptyView;
    let bindGroups = this.bindGroups.get(view);
    if (!bindGroups) {
      bindGroups = [];
      this.bindGroups.set(view, bindGroups);
    }
    bindGroups[chunkIndex] ??= this.device.createBindGroup({
      label: LABEL,
      layout: this.layout,
      entries: [
        {binding: 0, resource: this.passes.getBinding(chunkIndex)},
        {binding: 1, resource: view},
        {binding: 2, resource: this.sampler},
      ],
    });
    return bindGroups[chunkIndex];
  }

  dispose(): void {
    this.empty.destroy();
  }
}

export {PassBindGroups};
