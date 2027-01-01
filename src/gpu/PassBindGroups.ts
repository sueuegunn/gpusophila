import type {AmbientOcclusion} from './AmbientOcclusion.ts';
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
      {binding: 3, visibility, texture: {sampleType: 'unfilterable-float'}},
    ],
  });
};

/** Bind group 0, which every renderer shares: the camera, the light, the shadows and the occlusion of a pass */
class PassBindGroups {
  readonly layout: GPUBindGroupLayout;
  private readonly device: GPUDevice;
  private readonly passes: FrameArena;
  private readonly sampler: GPUSampler;
  /** These fill the places of the shadow map and the occlusion in a pass that has none. They are never read. */
  private readonly empty: GPUTexture;
  private readonly emptyView: GPUTextureView;
  private readonly emptyOcclusion: GPUTexture;
  private readonly emptyOcclusionView: GPUTextureView;
  /** shadow map -> occlusion -> index of a chunk -> bind group */
  private readonly bindGroups: WeakMap<GPUTextureView, WeakMap<GPUTextureView, GPUBindGroup[]>>;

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
    this.emptyOcclusion = device.createTexture({
      label: 'gpusophila empty occlusion',
      size: {width: 1, height: 1},
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.emptyOcclusionView = this.emptyOcclusion.createView();
    this.bindGroups = new WeakMap();
  }

  get(chunkIndex: number, shadowMap: ShadowMap | null, occlusion: AmbientOcclusion | null): GPUBindGroup {
    const view = shadowMap?.textureView ?? this.emptyView;
    const occlusionView = occlusion?.resultView ?? this.emptyOcclusionView;
    const bindGroups = this.getChunks(view, occlusionView);
    bindGroups[chunkIndex] ??= this.device.createBindGroup({
      label: LABEL,
      layout: this.layout,
      entries: [
        {binding: 0, resource: this.passes.getBinding(chunkIndex)},
        {binding: 1, resource: view},
        {binding: 2, resource: this.sampler},
        {binding: 3, resource: occlusionView},
      ],
    });
    return bindGroups[chunkIndex];
  }

  private getChunks(view: GPUTextureView, occlusionView: GPUTextureView): GPUBindGroup[] {
    let byOcclusion = this.bindGroups.get(view);
    if (!byOcclusion) {
      byOcclusion = new WeakMap();
      this.bindGroups.set(view, byOcclusion);
    }
    let bindGroups = byOcclusion.get(occlusionView);
    if (!bindGroups) {
      bindGroups = [];
      byOcclusion.set(occlusionView, bindGroups);
    }
    return bindGroups;
  }

  dispose(): void {
    this.emptyOcclusion.destroy();
    this.empty.destroy();
  }
}

export {PassBindGroups};
