const LABEL = 'gpusophila mipmap';

const WGSL = /* wgsl */`
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
  // one triangle that covers the whole target
  let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return VertexOutput(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  return textureSample(source, linearSampler, input.uv);
}
`;

/** Fills the smaller sizes of a texture, which WebGPU does not do by itself */
class MipmapGenerator {
  private readonly device: GPUDevice;
  /** An sRGB format averages the amount of light, so that details do not get darker */
  private readonly format: GPUTextureFormat;
  private pipeline: GPURenderPipeline | null;
  private sampler: GPUSampler | null;

  constructor(device: GPUDevice, format: GPUTextureFormat) {
    this.device = device;
    this.format = format;
    this.pipeline = null;
    this.sampler = null;
  }

  generate(texture: GPUTexture): void {
    if (texture.mipLevelCount <= 1) {
      return;
    }
    const encoder = this.device.createCommandEncoder({label: LABEL});
    for (let level = 1; level < texture.mipLevelCount; level++) {
      this.drawLevel(encoder, texture, level);
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private drawLevel(encoder: GPUCommandEncoder, texture: GPUTexture, level: number): void {
    const {device, format} = this;
    this.pipeline ??= this.createPipeline();
    this.sampler ??= device.createSampler({label: LABEL, minFilter: 'linear'});
    const source = texture.createView({format, baseMipLevel: level - 1, mipLevelCount: 1});
    const view = texture.createView({format, baseMipLevel: level, mipLevelCount: 1});

    const pass = encoder.beginRenderPass({label: LABEL, colorAttachments: [{view, loadOp: 'clear', storeOp: 'store'}]});
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      label: LABEL,
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [{binding: 0, resource: source}, {binding: 1, resource: this.sampler}],
    }));
    pass.draw(3);
    pass.end();
  }

  private createPipeline(): GPURenderPipeline {
    const module = this.device.createShaderModule({label: LABEL, code: WGSL});
    return this.device.createRenderPipeline({
      label: LABEL,
      layout: 'auto',
      vertex: {module},
      fragment: {module, targets: [{format: this.format}]},
    });
  }
}

export {MipmapGenerator};
