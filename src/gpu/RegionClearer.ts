import {DEPTH_FORMAT} from './CanvasTarget.ts';
import {PASS_WGSL, getFragmentConstants} from './commonWgsl.ts';
import type {Pass} from './Pass.ts';

const WGSL = /* wgsl */`
${PASS_WGSL}
@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  // one triangle that covers the whole viewport
  let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(uv * 2.0 - 1.0, 1.0, 1.0);
}

@fragment
fn fragmentMain() -> @location(0) vec4f {
  return encodeOutput(pass_.clearColor);
}
`;

/** Fills only the viewport of a pass, which loadOp can not do */
class RegionClearer {
  private readonly device: GPUDevice;
  private readonly passLayout: GPUBindGroupLayout;
  private readonly pipelines: Map<string, GPURenderPipeline>;

  constructor(device: GPUDevice, passLayout: GPUBindGroupLayout) {
    this.device = device;
    this.passLayout = passLayout;
    this.pipelines = new Map();
  }

  draw(pass: Pass): void {
    let pipeline = this.pipelines.get(pass.formatKey);
    if (!pipeline) {
      pipeline = this.createPipeline(pass);
      this.pipelines.set(pass.formatKey, pipeline);
    }
    pass.encoder?.setPipeline(pipeline);
    pass.encoder?.draw(3);
  }

  private createPipeline({colorFormat, samples, colorMode}: Pass): GPURenderPipeline {
    const {device, passLayout} = this;
    const label = 'gpusophila region clearer';
    const module = device.createShaderModule({label, code: WGSL});
    return device.createRenderPipeline({
      label,
      layout: device.createPipelineLayout({label, bindGroupLayouts: [passLayout]}),
      vertex: {module},
      fragment: {module, constants: getFragmentConstants(colorMode), targets: [{format: colorFormat}]},
      depthStencil: {format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always'},
      multisample: {count: samples},
    });
  }
}

export {RegionClearer};
