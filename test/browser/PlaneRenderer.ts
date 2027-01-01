import type {Gpu, Pass} from '../../src/index.ts';
import {PASS_WGSL, getFragmentConstants} from '../../src/gpu/commonWgsl.ts';

const WGSL = /* wgsl */`
${PASS_WGSL}
override X: f32;
override Y: f32;
override HALF: f32;

struct Output {
  @builtin(position) position: vec4f,
  @location(0) worldPosition: vec3f,
}

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> Output {
  let corners = array(vec2f(-1, 1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, -1));
  let worldPosition = vec3f(X + corners[index].x * HALF, Y, corners[index].y * HALF);
  return Output(gs_internal_pass.viewProjection * vec4f(worldPosition, 1.0), worldPosition);
}

@fragment
fn fragmentMain(input: Output) -> @location(0) vec4f {
  gs_internal_measurePixel(input.worldPosition);
  return gs_internal_encodeOutput(vec4f(gs_internal_getSunlight(input.worldPosition, vec3f(0.0, 1.0, 0.0)), 1.0));
}
`;

type Plane = {readonly x: number; readonly y: number; readonly half: number};

/** Another renderer, which shares nothing with StandardRenderer but the pass. Draws a white square that faces up. */
class PlaneRenderer {
  private readonly gpu: Gpu;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
  }

  draw(pass: Pass, {x, y, half}: Plane): void {
    const {device, frameData} = this.gpu;
    const {color, depth, samples, colorMode} = pass.format;
    const module = device.createShaderModule({code: WGSL});
    const constants = {X: x, Y: y, HALF: half};
    pass.encoder!.setPipeline(device.createRenderPipeline({
      layout: device.createPipelineLayout({bindGroupLayouts: [frameData.passBindGroups.layout]}),
      vertex: {module, constants},
      fragment: color ? {module, constants: getFragmentConstants(colorMode), targets: [{format: color}]} : undefined,
      primitive: {topology: 'triangle-strip', cullMode: 'back'},
      depthStencil: {format: depth, depthWriteEnabled: true, depthCompare: 'less'},
      multisample: {count: samples},
    }));
    pass.encoder!.draw(4);
  }
}

export {PlaneRenderer};
