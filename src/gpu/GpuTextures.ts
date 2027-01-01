import type {AssetImage, AssetSampler, AssetTexture} from '../asset/AssetPack.ts';
import {warn} from '../log.ts';
import type {ColorMode} from './colorMode.ts';
import {MipmapGenerator} from './MipmapGenerator.ts';

// The bytes are always sRGB. The view decides whether a shader receives them converted to linear.
const FORMAT = 'rgba8unorm';
const SRGB_FORMAT = 'rgba8unorm-srgb';

type TextureBindGroups = {
  /** For the color modes that calculate in linear */
  readonly linear: GPUBindGroup;
  readonly srgb: GPUBindGroup;
};

const createLayout = (device: GPUDevice): GPUBindGroupLayout => device.createBindGroupLayout({
  label: 'gpusophila texture',
  entries: [
    {binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {}},
    {binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {}},
  ],
});

const toSamplerDescriptor = (
  {wrapU, wrapV, magFilter, minFilter, mipmapFilter}: AssetSampler,
  maxAnisotropy: number,
): GPUSamplerDescriptor => ({
  label: 'gpusophila sampler',
  addressModeU: wrapU,
  addressModeV: wrapV,
  magFilter,
  minFilter,
  mipmapFilter: mipmapFilter === 'none' ? 'nearest' : mipmapFilter,
  // WebGPU allows it only if everything is smooth, and a model that is not wants to show its pixels
  maxAnisotropy: [magFilter, minFilter, mipmapFilter].every((filter) => filter === 'linear') ? maxAnisotropy : 1,
  lodMaxClamp: mipmapFilter === 'none' ? 0 : 32,
});

/** Bind group 2: a texture and its sampler. Textures are a part of the ledger of GpuResources. */
class GpuTextures {
  readonly layout: GPUBindGroupLayout;

  private readonly device: GPUDevice;
  private readonly mipmaps: MipmapGenerator;
  /** `null` if the image can not be used */
  private readonly images: Map<AssetImage, GPUTexture | null>;
  private readonly bindGroups: Map<AssetTexture | null, TextureBindGroups>;
  private white: GPUTexture | null;
  private _maxAnisotropy: number;

  constructor(device: GPUDevice) {
    this.device = device;
    this.layout = createLayout(device);
    this.mipmaps = new MipmapGenerator(device, SRGB_FORMAT);
    this.images = new Map();
    this.bindGroups = new Map();
    this.white = null;
    this._maxAnisotropy = 1;
  }

  get maxAnisotropy(): number {
    return this._maxAnisotropy;
  }

  set maxAnisotropy(value: number) {
    if (value !== this._maxAnisotropy) {
      this._maxAnisotropy = value;
      // they have the samplers
      this.bindGroups.clear();
    }
  }

  /** `null` is plain white */
  getBindGroup(asset: AssetTexture | null, mode: ColorMode): GPUBindGroup {
    let bindGroups = this.bindGroups.get(asset);
    if (!bindGroups) {
      bindGroups = this.createBindGroups(asset);
      this.bindGroups.set(asset, bindGroups);
    }
    return mode === 'srgb' ? bindGroups.srgb : bindGroups.linear;
  }

  private createBindGroups(asset: AssetTexture | null): TextureBindGroups {
    const {device, layout} = this;
    const texture = (asset && this.getTexture(asset.image)) ?? this.getWhite();
    const sampler = device.createSampler(asset ? toSamplerDescriptor(asset.sampler, this._maxAnisotropy) : {});
    const create = (format: GPUTextureFormat): GPUBindGroup => device.createBindGroup({
      label: 'gpusophila texture',
      layout,
      entries: [{binding: 0, resource: texture.createView({format})}, {binding: 1, resource: sampler}],
    });
    return {linear: create(SRGB_FORMAT), srgb: create(FORMAT)};
  }

  private getTexture(image: AssetImage): GPUTexture | null {
    let texture = this.images.get(image);
    if (texture === undefined) {
      texture = this.upload(image);
      this.images.set(image, texture);
    }
    return texture;
  }

  private upload({source}: AssetImage): GPUTexture | null {
    const {width, height} = source;
    const {maxTextureDimension2D} = this.device.limits;
    if (Math.max(width, height) > maxTextureDimension2D) {
      warn(`an image of ${width}x${height} is larger than this GPU allows (${maxTextureDimension2D}), so it is drawn in white.`);
      return null;
    }
    const texture = this.createTexture(width, height, Math.floor(Math.log2(Math.max(width, height))) + 1);
    this.device.queue.copyExternalImageToTexture({source}, {texture}, {width, height});
    this.mipmaps.generate(texture);
    return texture;
  }

  private getWhite(): GPUTexture {
    if (!this.white) {
      this.white = this.createTexture(1, 1, 1);
      this.device.queue.writeTexture({texture: this.white}, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
    }
    return this.white;
  }

  private createTexture(width: number, height: number, mipLevelCount: number): GPUTexture {
    return this.device.createTexture({
      label: 'gpusophila asset',
      size: {width, height},
      mipLevelCount,
      format: FORMAT,
      viewFormats: [SRGB_FORMAT],
      // copyExternalImageToTexture() also needs RENDER_ATTACHMENT
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  /** Forgets the asset, and returns the texture that the caller must destroy */
  remove(asset: AssetTexture): GPUTexture | undefined {
    const texture = this.images.get(asset.image) ?? undefined;
    this.bindGroups.delete(asset);
    this.images.delete(asset.image);
    return texture;
  }

  dispose(): void {
    for (const texture of this.images.values()) {
      texture?.destroy();
    }
    this.white?.destroy();
    this.images.clear();
    this.bindGroups.clear();
    this.white = null;
  }
}

export {GpuTextures};
