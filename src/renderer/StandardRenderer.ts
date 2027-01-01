import {Matrix3, Matrix4} from 'mathue';
import type {AssetPrimitive} from '../asset/AssetPack.ts';
import type {ModelInstance} from '../asset/ModelInstance.ts';
import {DEPTH_FORMAT} from '../gpu/CanvasTarget.ts';
import {writeColor} from '../gpu/colorMode.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {InstanceStruct} from '../gpu/InstanceStruct.ts';
import type {Pass} from '../gpu/Pass.ts';
import {fail} from '../log.ts';
import {STANDARD_WGSL} from './standardWgsl.ts';

const LABEL = 'gpusophila standard';
const INSTANCE_FLOATS = InstanceStruct.byteSize / 4;

// reused by every draw, to allocate nothing in the render loop
const modelMatrix = Matrix4.identity();
const normalMatrix = Matrix3.identity();

/** Writes the record of one individual, and returns whether it is mirrored */
const writeInstance = (
  out: Float32Array,
  offset: number,
  instance: ModelInstance,
  renderableIndex: number,
  pass: Pass,
): boolean => {
  const {offsets} = InstanceStruct;
  const {primitive, pose} = instance.renderables[renderableIndex];
  instance.transform.multiplyTo(modelMatrix.setIdentity()).multiply(pose.matrix);
  out.set(modelMatrix.elements, offset + offsets.model);

  // there is no normal matrix if the scale is 0
  const {elements} = normalMatrix.setNormalMatrix(modelMatrix) ?? normalMatrix.setIdentity();
  for (let column = 0; column < 3; column++) {
    // each column of mat3x3f takes 4 floats
    const start = offset + offsets.normalMatrix + column * 4;
    out[start] = elements[column * 3];
    out[start + 1] = elements[column * 3 + 1];
    out[start + 2] = elements[column * 3 + 2];
    out[start + 3] = 0;
  }

  writeColor(out, offset + offsets.baseColor, primitive.material.baseColor, pass.colorMode);
  return modelMatrix.determinant() < 0;
};

/**
 * Draws models with diffuse lighting. \
 * Consecutive instances of the same pack are drawn by one draw call for each primitive, \
 * so put them side by side in the array.
 */
class StandardRenderer {
  private readonly gpu: Gpu;
  /** pass format -> vertex layout -> pipeline */
  private readonly pipelines: Map<string, Map<string, GPURenderPipeline>>;
  private readonly layoutKeys: WeakMap<AssetPrimitive, string>;
  private module: GPUShaderModule | null;
  private _isDisposed: boolean;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.pipelines = new Map();
    this.layoutKeys = new WeakMap();
    this.module = null;
    this._isDisposed = false;
  }

  /** Draws the instances in order, as they are at the time of this call */
  draw(pass: Pass, instances: readonly ModelInstance[]): void {
    this.assertDrawable(pass, instances);
    if (!pass.encoder || this.gpu.isLost) {
      return;
    }

    for (const instance of instances) {
      instance.updatePose();
    }
    let start = 0;
    while (start < instances.length) {
      const {pack, renderables} = instances[start];
      let end = start + 1;
      while (end < instances.length && instances[end].pack === pack) {
        end++;
      }
      for (let index = 0; index < renderables.length; index++) {
        this.drawPrimitive(pass, pass.encoder, instances, start, end, index);
      }
      start = end;
    }
  }

  private assertDrawable(pass: Pass, instances: readonly ModelInstance[]): void {
    const {gpu} = this;
    if (this._isDisposed) {
      fail('standard.draw(): the renderer has already been disposed.');
    }
    if (pass.frame.gpu !== gpu) {
      fail('standard.draw(): the pass belongs to another Gpu. Create the renderer with the same Gpu as the pass.');
    }
    if (pass.isEnded || pass.frame.isSubmitted) {
      fail('standard.draw(): the pass has already ended. Call draw() before pass.end().');
    }
    for (const {pack} of instances) {
      if (gpu.resources.isReleased(pack)) {
        fail('standard.draw(): the pack of an instance was released by gpu.release(). Stop drawing its instances before releasing it.');
      }
    }
  }

  /** Draws one primitive of instances[start..end), which share a pack */
  private drawPrimitive(
    pass: Pass,
    encoder: GPURenderPassEncoder,
    instances: readonly ModelInstance[],
    start: number,
    end: number,
    renderableIndex: number,
  ): void {
    const {resources, instanceArena} = this.gpu;
    const {primitive} = instances[start].renderables[renderableIndex];
    const {position, normal, indices} = primitive;
    encoder.setVertexBuffer(0, resources.getBuffer(position.buffer), position.byteOffset);
    encoder.setVertexBuffer(1, resources.getBuffer(normal.buffer), normal.byteOffset);
    encoder.setIndexBuffer(resources.getBuffer(indices.buffer), indices.format, indices.byteOffset);

    // a draw call can cover the slots that are in the same chunk and have the same winding
    let chunk = instanceArena.current;
    let isMirrored = false;
    let first = 0;
    let count = 0;
    const flush = (): void => {
      if (count > 0) {
        encoder.setPipeline(this.getPipeline(pass, primitive, isMirrored));
        encoder.setBindGroup(1, chunk.bindGroup);
        encoder.drawIndexed(indices.count, count, 0, 0, first);
      }
    };
    for (let index = start; index < end; index++) {
      const slot = instanceArena.allocate();
      const {current} = instanceArena;
      const mirrored = writeInstance(current.data, slot * INSTANCE_FLOATS, instances[index], renderableIndex, pass);
      if (current !== chunk || mirrored !== isMirrored) {
        flush();
        chunk = current;
        isMirrored = mirrored;
        count = 0;
      }
      if (count === 0) {
        first = slot;
      }
      count++;
    }
    flush();
  }

  private getPipeline(pass: Pass, primitive: AssetPrimitive, isMirrored: boolean): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }

    let layoutKey = this.layoutKeys.get(primitive);
    if (layoutKey === undefined) {
      const {position, normal} = primitive;
      layoutKey = `${position.format}:${position.byteStride}|${normal.format}:${normal.byteStride}`;
      this.layoutKeys.set(primitive, layoutKey);
    }
    const key = isMirrored ? `${layoutKey}|mirrored` : layoutKey;
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = this.createPipeline(pass, primitive, isMirrored);
      pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  private createPipeline(pass: Pass, {position, normal}: AssetPrimitive, isMirrored: boolean): GPURenderPipeline {
    const {device, passLayout, instanceLayout} = this.gpu;
    this.module ??= device.createShaderModule({label: LABEL, code: STANDARD_WGSL});
    const {module} = this;
    return device.createRenderPipeline({
      label: LABEL,
      layout: device.createPipelineLayout({label: LABEL, bindGroupLayouts: [passLayout, instanceLayout]}),
      vertex: {
        module,
        buffers: [position, normal].map(({format, byteStride}, shaderLocation) => ({
          arrayStride: byteStride,
          attributes: [{shaderLocation, format, offset: 0}],
        })),
      },
      fragment: {
        module,
        constants: getFragmentConstants(pass.colorMode),
        targets: [{format: pass.colorFormat}],
      },
      // mirroring turns the front of a triangle clockwise
      primitive: {topology: 'triangle-list', cullMode: 'back', frontFace: isMirrored ? 'cw' : 'ccw'},
      depthStencil: {format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less'},
      multisample: {count: pass.samples},
    });
  }

  dispose(): void {
    this._isDisposed = true;
    this.pipelines.clear();
    this.module = null;
  }
}

export {StandardRenderer};
