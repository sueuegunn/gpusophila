import {Gpu, type GpuOptions} from '../src/index.ts';

type Call = {readonly name: string; readonly args: readonly any[]};

const define = (target: object, name: string, value: unknown): void => {
  Object.defineProperty(target, name, {value, configurable: true, writable: true});
};

// constants and objects that exist only in a browser
define(globalThis, 'GPUBufferUsage', {INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, COPY_DST: 8});
define(globalThis, 'GPUTextureUsage', {COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16});
define(globalThis, 'GPUShaderStage', {VERTEX: 1, FRAGMENT: 2, COMPUTE: 4});
define(globalThis, 'devicePixelRatio', 1);
define(globalThis.navigator, 'gpu', {getPreferredCanvasFormat: () => 'bgra8unorm'});

/** Records the calls to WebGPU, without drawing anything */
const createFakeGpu = (options: GpuOptions = {}, shaderMessages: readonly Partial<GPUCompilationMessage>[] = []) => {
  const calls: Call[] = [];
  let lose: (info: GPUDeviceLostInfo) => void = () => {};

  const record = (name: string, result: (...args: any[]) => unknown = () => undefined) => (...args: any[]) => {
    calls.push({name, args});
    return result(...args);
  };
  const createTexture = ({size, mipLevelCount = 1, sampleCount = 1}: any) => ({
    ...size,
    mipLevelCount,
    sampleCount,
    createView: (descriptor: unknown) => ({descriptor}),
    destroy: record('texture.destroy'),
  });
  const passEncoder = Object.fromEntries([
    'setViewport', 'setScissorRect', 'setBindGroup', 'setPipeline', 'setVertexBuffer', 'setIndexBuffer',
    'draw', 'drawIndexed', 'end',
  ].map((name) => [name, record(name)]));
  const computeEncoder = Object.fromEntries([
    'setPipeline', 'setBindGroup', 'dispatchWorkgroups', 'end',
  ].map((name) => [name, record(`compute.${name}`)]));
  const device = {
    limits: {
      maxTextureDimension2D: 8192, maxStorageBuffersPerShaderStage: 8, maxComputeWorkgroupsPerDimension: 65535,
      maxSampledTexturesPerShaderStage: 16, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 32,
      maxStorageBufferBindingSize: 2 ** 27, maxBufferSize: 2 ** 28,
    },
    lost: new Promise<GPUDeviceLostInfo>((resolve) => {
      lose = resolve;
    }),
    queue: {
      submit: record('submit'),
      writeTexture: record('writeTexture'),
      copyExternalImageToTexture: record('copyExternalImageToTexture'),
      // copied, because the source is reused
      writeBuffer: (buffer: unknown, offset: number, data: Float32Array, start: number, length: number) => {
        calls.push({name: 'writeBuffer', args: [buffer, offset, data.slice(start, start + length)]});
      },
    },
    createBuffer: record('createBuffer', (descriptor) => {
      const mapped = new ArrayBuffer(descriptor.mappedAtCreation ? descriptor.size : 0);
      return {
        descriptor, mapped, size: descriptor.size, getMappedRange: () => mapped, unmap: () => {}, destroy: record('buffer.destroy'),
      };
    }),
    createTexture: record('createTexture', createTexture),
    createBindGroupLayout: record('createBindGroupLayout', () => ({})),
    createBindGroup: record('createBindGroup', (descriptor) => ({descriptor})),
    createPipelineLayout: record('createPipelineLayout', () => ({})),
    createShaderModule: record('createShaderModule', () => ({getCompilationInfo: async () => ({messages: shaderMessages})})),
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createRenderPipeline: record('createRenderPipeline', (descriptor) => ({descriptor, getBindGroupLayout: () => ({})})),
    createSampler: record('createSampler', () => ({})),
    createComputePipeline: record('createComputePipeline', () => ({})),
    createCommandEncoder: record('createCommandEncoder', () => ({
      beginComputePass: () => computeEncoder,
      beginRenderPass: record('beginRenderPass', () => passEncoder),
      finish: () => ({}),
    })),
    destroy: record('device.destroy'),
  };
  const canvas = {
    width: 300,
    height: 150,
    clientWidth: 400,
    clientHeight: 200,
    style: {},
    getContext: () => ({
      configure: record('configure'),
      unconfigure: record('unconfigure'),
      getCurrentTexture: () => createTexture({size: {}}),
    }),
  };

  const gpu = Gpu.create(device as unknown as GPUDevice, options);
  return {
    gpu,
    canvas: canvas as unknown as HTMLCanvasElement,
    calls,
    callsOf: (name: string) => calls.filter((call) => call.name === name).map(({args}) => args),
    loseDevice: async (reason: GPUDeviceLostReason): Promise<void> => {
      lose({reason, message: 'test'} as GPUDeviceLostInfo);
      await Promise.resolve();
    },
  };
};

export {createFakeGpu};
