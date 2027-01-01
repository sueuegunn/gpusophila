// Measures the bytes that applying animations and the draw() of renderers allocate per call once optimized by V8, the engine of Chrome.
// Run `bun run build` first, then `bun run check:alloc`. Bun can not run this because its engine is not V8.
import {Vector3} from 'mathue';
import {readFile} from 'node:fs/promises';
import {BoxFactory, Color, DirectionalLight, GltfLoader, Gpu, PerspectiveCamera, ShaderRenderer, StandardRenderer} from '../dist/index.js';

const DRAWS = 100;
const INSTANCES = 50;
const FOXES = 5;
const WARMUP_FRAMES = 40;
const MEASURED_FRAMES = 10;
const MAX_ATTEMPTS = 6;
const MAX_BYTES_PER_DRAW = 8;

if (typeof gc !== 'function') {
  throw new Error('Run with node --expose-gc');
}

const define = (target, name, value) => Object.defineProperty(target, name, {value, configurable: true});
const flags = new Proxy({}, {get: () => 0});
define(globalThis, 'GPUBufferUsage', flags);
define(globalThis, 'GPUTextureUsage', flags);
define(globalThis, 'GPUShaderStage', flags);
define(globalThis, 'navigator', {gpu: {getPreferredCanvasFormat: () => 'bgra8unorm'}});

// A device that does nothing. Each method has its own function, because what they receive is different.
const nothing = (...names) => Object.fromEntries(names.map((name) => [name, () => {}]));
const objects = (...names) => Object.fromEntries(names.map((name) => [name, () => ({})]));
const texture = {createView: () => ({}), destroy() {}};
const passEncoder = nothing(
  'setViewport', 'setScissorRect', 'setBindGroup', 'setPipeline', 'setVertexBuffer', 'setIndexBuffer',
  'draw', 'drawIndexed', 'end',
);
const device = {
  ...objects(
    'createBindGroupLayout', 'createBindGroup', 'createPipelineLayout', 'createRenderPipeline', 'createSampler',
  ),
  limits: {
    maxTextureDimension2D: 8192, maxStorageBuffersPerShaderStage: 8, maxComputeWorkgroupsPerDimension: 65535,
    maxSampledTexturesPerShaderStage: 16, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 32,
    maxStorageBufferBindingSize: 2 ** 27, maxBufferSize: 2 ** 28,
  },
  lost: new Promise(() => {}),
  queue: nothing('submit', 'writeBuffer', 'writeTexture', 'copyExternalImageToTexture'),
  createShaderModule: () => ({getCompilationInfo: async () => ({messages: []})}),
  pushErrorScope() {},
  popErrorScope: async () => null,
  createTexture: ({size: {width, height}}) => ({...texture, width, height}),
  createBuffer: ({size}) => ({getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {}}),
  createCommandEncoder: () => ({beginRenderPass: () => passEncoder, finish: () => ({})}),
};
const canvas = {
  width: 100,
  height: 100,
  getContext: () => ({configure() {}, unconfigure() {}, getCurrentTexture: () => texture}),
};

const gpu = Gpu.create(device);
const standard = new StandardRenderer(gpu);
const white = Color.linear(1, 1, 1);
const shader = await ShaderRenderer.create(gpu, {
  uniforms: {time: 'f32', offset: 'vec3f', tint: 'color'},
  vertex: 'fn moveVertex(vertex: gs_Vertex) -> gs_Vertex { return vertex; }',
});
const fields = {position: 'vec3f'};
const points = gpu.createStorageBuffer({fields, count: 1000});
const copier = await ShaderRenderer.create(gpu, {uniforms: {time: 'f32'}, buffers: {points: {fields, access: 'read'}}, alphaMode: 'add'});
const scene = gpu.createFramebuffer({size: {width: 10, height: 10}, textures: {depth: 'r32float'}});
const reader = await ShaderRenderer.create(gpu, {textures: {scene: {depth: 'r32float'}}});
const readerOptions = {textures: {scene}};
const copiesOptions = {count: 1000, uniforms: {time: 0.5}, buffers: {points}};
const shaderOptions = {uniforms: {time: 0.5, offset: new Vector3(0.1, 0.2, 0.3), tint: Color.fromHex('#14b8a6')}};
const passOptions = {
  target: gpu.createCanvasTarget(canvas),
  camera: new PerspectiveCamera({
    position: new Vector3(0, 0, 5), target: Vector3.zero(), up: new Vector3(0, 1, 0), verticalFov: 1, near: 0.1, far: 10,
  }),
  light: new DirectionalLight({direction: new Vector3(0, -1, 0), color: white}),
};
const shadowOptions = {target: gpu.createShadowMap(), light: passOptions.light, center: Vector3.zero(), radius: 10};
const occlusion = gpu.createAmbientOcclusion(passOptions.target);
const depthOptions = {target: occlusion, camera: passOptions.camera, radius: 1};
const pack = BoxFactory.create({size: Vector3.one(), color: white});
const instances = Array.from({length: INSTANCES}, (_, index) => {
  const instance = pack.instantiate();
  // not whole numbers, and both windings
  instance.transform.position.set(index + 0.1, 0.2, 0.3);
  instance.transform.scale.set(index % 10 === 0 ? -1.5 : 1.5, 1, 1);
  return instance;
});

const foxPack = await GltfLoader.load(new URL('../demo/models/fox/Fox.gltf', import.meta.url).href, {
  loadBinary: async (url) => new Uint8Array(await readFile(new URL(url))).buffer,
  decodeImage: async () => ({width: 1, height: 1}),
});
const foxes = Array.from({length: FOXES}, () => foxPack.instantiate());

// A fraction takes memory when it is passed to a function, which is the cost of the caller.
// The string makes V8 keep these in the array as objects, so that only what the library allocates is measured.
const times = ['', ...Array.from({length: DRAWS + FOXES}, (_, i) => (i * 0.0123) % 0.7 + 0.001)];

const drawAll = (pass) => {
  for (let i = 0; i < DRAWS; i++) {
    standard.draw(pass, instances);
    for (let j = 0; j < FOXES; j++) {
      foxes[j].applyAnimation('Walk', times[1 + i + j]);
      foxes[j].blendAnimation('Run', times[1 + i + j], times[1 + i]);
    }
    standard.draw(pass, foxes);
    shader.draw(pass, instances, shaderOptions);
    reader.draw(pass, instances, readerOptions);
    copier.drawCopies(pass, instances[0], copiesOptions);
  }
};

const measurePass = (pass) => {
  gc();
  const before = process.memoryUsage().heapUsed;
  drawAll(pass);
  const bytes = process.memoryUsage().heapUsed - before;
  pass.end();
  return bytes;
};

const beginPasses = (frame) => [
  () => frame.beginShadowPass(shadowOptions),
  () => frame.beginDepthPass(depthOptions),
  () => frame.beginPass({...passOptions, shadow: shadowOptions.target, occlusion}),
];

/** Bytes allocated by the draws of the worst pass of one frame, without those of beginning and submitting it */
const measureFrame = () => {
  const frame = gpu.beginFrame();
  const bytes = beginPasses(frame).map((begin) => measurePass(begin()));
  frame.submit();
  return Math.min(...bytes) < 0 ? -1 : Math.max(...bytes);
};

const warmUp = () => {
  const first = gpu.beginFrame();
  first.beginFramebufferPass({target: scene, camera: passOptions.camera, clear: {depth: 1}}).end();
  first.submit();
  for (let i = 0; i < WARMUP_FRAMES; i++) {
    const frame = gpu.beginFrame();
    for (const begin of beginPasses(frame)) {
      const pass = begin();
      drawAll(pass);
      pass.end();
    }
    frame.submit();
  }
};

let bytes = Infinity;
// V8 optimizes in the background at its own pace, so retry before calling it an allocation
for (let attempt = 1; attempt <= MAX_ATTEMPTS && bytes > MAX_BYTES_PER_DRAW * DRAWS; attempt++) {
  warmUp();
  await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
  for (let i = 0; i < MEASURED_FRAMES; i++) {
    const measured = measureFrame();
    // the heap shrinks only if the GC ran while measuring, and then the number means nothing
    if (measured >= 0) {
      bytes = Math.min(bytes, measured);
    }
  }
}

const bytesPerDraw = bytes / DRAWS;
const result = `Drawing ${INSTANCES} boxes, ${FOXES} animated foxes, a custom shader and copies: ${bytesPerDraw.toFixed(1)} bytes/call`;
if (bytesPerDraw > MAX_BYTES_PER_DRAW) {
  console.error(`Allocating. ${result}`);
  process.exitCode = 1;
} else {
  console.log(`No allocations. ${result}`);
}
