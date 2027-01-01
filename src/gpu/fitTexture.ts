type FittedTexture = {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  readonly usage: GPUTextureUsageFlags;
  readonly sampleCount?: number;
  readonly viewFormats?: GPUTextureFormat[];
};

/** Returns the same texture if it still fits, or replaces it */
const fitTexture = (device: GPUDevice, texture: GPUTexture | null, descriptor: FittedTexture): GPUTexture => {
  const {width, height, sampleCount = 1, ...others} = descriptor;
  if (texture && texture.width === width && texture.height === height && texture.sampleCount === sampleCount) {
    return texture;
  }
  texture?.destroy();
  return device.createTexture({...others, size: {width, height}, sampleCount});
};

export {fitTexture};
