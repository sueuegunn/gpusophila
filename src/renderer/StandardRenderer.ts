import {Matrix3, Matrix4} from 'mathue';
import type {AssetPrimitive} from '../asset/AssetPack.ts';
import type {ModelInstance} from '../asset/ModelInstance.ts';
import type {Color} from '../Color.ts';
import {DEPTH_FORMAT} from '../gpu/CanvasTarget.ts';
import {writeColor, type ColorMode} from '../gpu/colorMode.ts';
import {getFragmentConstants} from '../gpu/commonWgsl.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {InstanceStruct} from '../gpu/InstanceStruct.ts';
import type {Pass} from '../gpu/Pass.ts';
import {fail} from '../log.ts';
import {STANDARD_WGSL} from './standardWgsl.ts';

type LayoutKeys = {
  readonly normally: string;
  readonly mirrored: string;
};

const LABEL = 'gpusophila standard';
const INSTANCE_FLOATS = InstanceStruct.byteSize / 4;

// reused by every draw, to allocate nothing in the render loop
const modelMatrix = Matrix4.identity();
const normalMatrix = Matrix3.identity();

/** Calculates `modelMatrix`, and returns whether it is mirrored */
const updateModelMatrix = (instance: ModelInstance, renderableIndex: number): boolean => {
  const {pose} = instance.renderables[renderableIndex];
  instance.transform.multiplyTo(modelMatrix.setIdentity()).multiply(pose.matrix);

  // the sign of the determinant of the upper left 3x3
  // calculated here, because a method that returns a fraction allocates memory for it
  const {elements: e} = modelMatrix;
  const determinant =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[1] * (e[4] * e[10] - e[6] * e[8]) +
    e[2] * (e[4] * e[9] - e[5] * e[8]);
  if (Number.isNaN(determinant + e[12] + e[13] + e[14])) {
    fail('standard.draw(): the transform of an instance or its node has a value that is not a number.');
  }
  return determinant < 0;
};

/** Writes the record of one individual from `modelMatrix` */
const writeInstance = (out: Float32Array, offset: number, baseColor: Color, colorMode: ColorMode): void => {
  const {offsets} = InstanceStruct;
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
  writeColor(out, offset + offsets.baseColor, baseColor, colorMode);
};

/** Returns the end of the consecutive instances that share a pack with instances[start] */
const findPackEnd = (instances: readonly ModelInstance[], start: number): number => {
  let end = start + 1;
  while (end < instances.length && instances[end].pack === instances[start].pack) {
    end++;
  }
  return end;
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
  private readonly layoutKeys: WeakMap<AssetPrimitive, LayoutKeys>;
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
      const end = findPackEnd(instances, start);
      const {renderables} = instances[start];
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
    this.bindGeometry(encoder, instances[start].renderables[renderableIndex].primitive);
    let next = start;
    while (next < end) {
      next = this.drawRun(pass, encoder, instances, next, end, renderableIndex);
    }
  }

  private bindGeometry(encoder: GPURenderPassEncoder, {position, normal, indices}: AssetPrimitive): void {
    const {resources} = this.gpu;
    encoder.setVertexBuffer(0, resources.getBuffer(position.buffer), position.byteOffset);
    encoder.setVertexBuffer(1, resources.getBuffer(normal.buffer), normal.byteOffset);
    encoder.setIndexBuffer(resources.getBuffer(indices.buffer), indices.format, indices.byteOffset);
  }

  /**
   * Draws as many instances as one draw call can, and returns the index of the next one. \
   * They must be in the same chunk, and have the same winding.
   */
  private drawRun(
    pass: Pass,
    encoder: GPURenderPassEncoder,
    instances: readonly ModelInstance[],
    start: number,
    end: number,
    renderableIndex: number,
  ): number {
    const {instanceArena} = this.gpu;
    const {primitive} = instances[start].renderables[renderableIndex];
    const {baseColor} = primitive.material;

    const isMirrored = updateModelMatrix(instances[start], renderableIndex);
    const first = instanceArena.allocate();
    const {data, bindGroup} = instanceArena.current;
    writeInstance(data, first * INSTANCE_FLOATS, baseColor, pass.colorMode);

    let next = start + 1;
    while (
      next < end && !instanceArena.isFull &&
      updateModelMatrix(instances[next], renderableIndex) === isMirrored
    ) {
      writeInstance(data, instanceArena.allocate() * INSTANCE_FLOATS, baseColor, pass.colorMode);
      next++;
    }

    encoder.setPipeline(this.getPipeline(pass, primitive, isMirrored));
    encoder.setBindGroup(1, bindGroup);
    encoder.drawIndexed(primitive.indices.count, next - start, 0, 0, first);
    return next;
  }

  private getPipeline(pass: Pass, primitive: AssetPrimitive, isMirrored: boolean): GPURenderPipeline {
    let pipelines = this.pipelines.get(pass.formatKey);
    if (!pipelines) {
      pipelines = new Map();
      this.pipelines.set(pass.formatKey, pipelines);
    }

    const key = this.getLayoutKey(primitive, isMirrored);
    let pipeline = pipelines.get(key);
    if (!pipeline) {
      pipeline = this.createPipeline(pass, primitive, isMirrored);
      pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  /** Kept for each primitive, because building a string allocates memory */
  private getLayoutKey(primitive: AssetPrimitive, isMirrored: boolean): string {
    let keys = this.layoutKeys.get(primitive);
    if (!keys) {
      const {position, normal} = primitive;
      const normally = `${position.format}:${position.byteStride}|${normal.format}:${normal.byteStride}`;
      keys = {normally, mirrored: `${normally}|mirrored`};
      this.layoutKeys.set(primitive, keys);
    }
    return isMirrored ? keys.mirrored : keys.normally;
  }

  private createPipeline(pass: Pass, {position, normal}: AssetPrimitive, isMirrored: boolean): GPURenderPipeline {
    const {device, passArena, instanceArena} = this.gpu;
    this.module ??= device.createShaderModule({label: LABEL, code: STANDARD_WGSL});
    const {module} = this;
    return device.createRenderPipeline({
      label: LABEL,
      layout: device.createPipelineLayout({label: LABEL, bindGroupLayouts: [passArena.layout, instanceArena.layout]}),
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
