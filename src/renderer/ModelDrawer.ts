import {Matrix3, Matrix4} from 'mathue';
import type {AssetPrimitive} from '../asset/AssetPack.ts';
import type {ModelInstance, Renderable} from '../asset/ModelInstance.ts';
import {writeColor, type ColorMode} from '../gpu/colorMode.ts';
import {getTexturesKey} from '../gpu/Framebuffer.ts';
import type {Gpu} from '../gpu/Gpu.ts';
import {InstanceStruct, MAX_COPIES} from '../gpu/InstanceStruct.ts';
import type {Pass} from '../gpu/Pass.ts';
import {fail} from '../log.ts';
import {writeBones} from './bones.ts';
import {ModelPipelines, isTransparent, type ModelShaderModule} from './ModelPipelines.ts';

const INSTANCE_FLOATS = InstanceStruct.byteSize / 4;

// reused by every draw, to allocate nothing in the render loop
const modelMatrix = Matrix4.identity();
const normalMatrix = Matrix3.identity();

/** Calculates `modelMatrix`, and returns whether it is mirrored */
const updateModelMatrix = (instance: ModelInstance, renderableIndex: number): boolean => {
  const {pose, skin} = instance.renderables[renderableIndex];
  instance.transform.multiplyTo(modelMatrix.setIdentity()).multiply(pose.matrix);

  // the sign of the determinant of the upper left 3x3
  // calculated here, because a method that returns a fraction allocates memory for it
  const {elements: e} = modelMatrix;
  const determinant =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[1] * (e[4] * e[10] - e[6] * e[8]) +
    e[2] * (e[4] * e[9] - e[5] * e[8]);
  if (Number.isNaN(determinant + e[12] + e[13] + e[14])) {
    fail('draw(): the transform of an instance or its node has a value that is not a number.');
  }
  if (skin) {
    // the bones already include the nodes
    instance.transform.multiplyTo(modelMatrix.setIdentity());
  }
  return determinant < 0;
};

/** Writes the record of one individual from `modelMatrix` */
const writeInstance = (out: Float32Array, offset: number, {primitive: {material}, skin}: Renderable, colorMode: ColorMode): void => {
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
  writeColor(out, offset + offsets.baseColor, material.baseColor, colorMode);
  out[offset + offsets.alphaCutoff] = material.alphaCutoff;
  out[offset + offsets.firstBone] = skin ? skin.firstBone : 0;
};

/** Returns the end of the consecutive instances that share a pack with instances[start] */
const findPackEnd = (instances: readonly ModelInstance[], start: number): number => {
  let end = start + 1;
  while (end < instances.length && instances[end].pack === instances[start].pack) {
    end++;
  }
  return end;
};

/** Draws models with any shader made by `createModelWgsl()` */
class ModelDrawer {
  private readonly gpu: Gpu;
  private readonly shader: ModelShaderModule;
  private readonly pipelines: ModelPipelines;
  private readonly targetKey: string | null;
  private _isDisposed: boolean;

  constructor(gpu: Gpu, shader: ModelShaderModule) {
    this.gpu = gpu;
    this.shader = shader;
    this.pipelines = new ModelPipelines(gpu, shader);
    this.targetKey = shader.target ? getTexturesKey(shader.target) : null;
    this._isDisposed = false;
  }

  /** Returns the encoder to give to `draw()`, or `null` if the device was lost and nothing can be drawn */
  begin(pass: Pass, instances: readonly ModelInstance[]): GPURenderPassEncoder | null {
    this.assertDrawable(pass);
    for (const instance of instances) {
      this.assertNotReleased(instance);
    }
    return this.gpu.isLost ? null : pass.encoder;
  }

  /** The same as `begin()`, for `drawCopies()` */
  beginCopies(pass: Pass, instance: ModelInstance): GPURenderPassEncoder | null {
    this.assertDrawable(pass);
    this.assertNotReleased(instance);
    return this.gpu.isLost ? null : pass.encoder;
  }

  draw(pass: Pass, encoder: GPURenderPassEncoder, instances: readonly ModelInstance[]): void {
    for (const instance of instances) {
      instance.updatePose();
      writeBones(this.gpu.frameData.bones, instance);
    }
    this.drawSolids(pass, encoder, instances);
    if (pass.format.kind === 'screen') {
      this.drawBlends(pass, encoder, instances);
    }
  }

  /** Draws one instance `count` times */
  drawCopies(pass: Pass, encoder: GPURenderPassEncoder, instance: ModelInstance, count: number): void {
    const {bones, instances: arena, instanceBindGroups, skinnedBindGroups} = this.gpu.frameData;
    instance.updatePose();
    writeBones(bones, instance);
    // those that blend are the last of the renderables
    const end = pass.format.kind === 'screen' ? instance.renderables.length : this.getBlendStart(instance);
    for (let index = 0; index < end; index++) {
      const renderable = instance.renderables[index];
      const {primitive, skin} = renderable;
      const isMirrored = updateModelMatrix(instance, index);
      const record = arena.allocate();
      const {data, chunkIndex} = arena;
      writeInstance(data, record * INSTANCE_FLOATS, renderable, pass.colorMode);

      this.bindPrimitive(pass, encoder, primitive);
      encoder.setPipeline(this.pipelines.get(pass, primitive.material, isMirrored, skin !== null, true));
      encoder.setBindGroup(1, skin ? skinnedBindGroups.get(chunkIndex, skin.boneChunk) : instanceBindGroups.get(chunkIndex));
      encoder.drawIndexed(primitive.indices.count, count, 0, 0, record * MAX_COPIES);
    }
  }

  /** Index of the first renderable that blends */
  private getBlendStart({blendStart, renderables}: ModelInstance): number {
    const {alphaMode} = this.shader;
    if (!alphaMode) {
      return blendStart;
    }
    return isTransparent(alphaMode) ? 0 : renderables.length;
  }

  /** The depth makes their order irrelevant, so they are drawn before everything that blends */
  private drawSolids(pass: Pass, encoder: GPURenderPassEncoder, instances: readonly ModelInstance[]): void {
    let start = 0;
    while (start < instances.length) {
      const end = findPackEnd(instances, start);
      const blendStart = this.getBlendStart(instances[start]);
      for (let index = 0; index < blendStart; index++) {
        this.drawPrimitive(pass, encoder, instances, start, end, index);
      }
      start = end;
    }
  }

  private drawBlends(pass: Pass, encoder: GPURenderPassEncoder, instances: readonly ModelInstance[]): void {
    let start = 0;
    while (start < instances.length) {
      const {renderables} = instances[start];
      const blendStart = this.getBlendStart(instances[start]);
      // with two or more, one draw call for each primitive would mix up the order of the instances
      const end = renderables.length - blendStart > 1 ? start + 1 : findPackEnd(instances, start);
      for (let index = blendStart; index < renderables.length; index++) {
        this.drawPrimitive(pass, encoder, instances, start, end, index);
      }
      start = end;
    }
  }

  private assertDrawable(pass: Pass): void {
    const {gpu, shader: {name}} = this;
    if (this._isDisposed) {
      fail(`${name}.draw(): the renderer has already been disposed.`);
    }
    if (pass.frame.gpu !== gpu) {
      fail(`${name}.draw(): the pass belongs to another Gpu. Create the renderer with the same Gpu as the pass.`);
    }
    if (pass.isEnded || pass.frame.isSubmitted) {
      fail(`${name}.draw(): the pass has already ended. Call draw() before pass.end().`);
    }
    this.assertSameTarget(pass);
  }

  /** Throws if the shader and the pass do not write the same things */
  private assertSameTarget({framebuffer: drawn, format}: Pass): void {
    const {shader: {name}, targetKey} = this;
    // any renderer without a target can draw a picture, even to a framebuffer
    const framebuffer = format.kind === 'framebuffer' ? drawn : null;
    if (targetKey === (framebuffer?.texturesKey ?? null)) {
      return;
    }
    if (targetKey === null) {
      fail(`${name}.draw(): this pass draws to a framebuffer, but the renderer does not. Draw the same instances with a ShaderRenderer that has \`target\`, or draw their colors with frame.beginPass().`);
    }
    if (!framebuffer) {
      fail(`${name}.draw(): the renderer writes to a framebuffer. Use it in a pass of frame.beginFramebufferPass().`);
    }
    fail(`${name}.draw(): the framebuffer has {${framebuffer.texturesKey}}, but the target of the renderer is {${targetKey}}. Use the same object for both.`);
  }

  private assertNotReleased({pack}: ModelInstance): void {
    if (this.gpu.resources.isReleased(pack)) {
      fail(`${this.shader.name}.draw(): the pack of an instance was released by gpu.release(). Stop drawing its instances before releasing it.`);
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
    this.bindPrimitive(pass, encoder, instances[start].renderables[renderableIndex].primitive);
    let next = start;
    while (next < end) {
      next = this.drawRun(pass, encoder, instances, next, end, renderableIndex);
    }
  }

  private bindPrimitive(pass: Pass, encoder: GPURenderPassEncoder, primitive: AssetPrimitive): void {
    const {resources} = this.gpu;
    const {positions, normals, uvs, skinning, indices, material} = primitive;
    encoder.setVertexBuffer(0, resources.getBuffer(positions));
    encoder.setVertexBuffer(1, resources.getBuffer(normals));
    encoder.setVertexBuffer(2, resources.getBuffer(uvs));
    if (skinning) {
      encoder.setVertexBuffer(3, resources.getBuffer(skinning.joints));
      encoder.setVertexBuffer(4, resources.getBuffer(skinning.weights));
    }
    encoder.setIndexBuffer(resources.getBuffer(indices.buffer), indices.format);
    encoder.setBindGroup(2, resources.textures.getBindGroup(material.baseColorTexture, pass.colorMode));
  }

  /**
   * Draws as many instances as one draw call can, and returns the index of the next one. \
   * They and their bones must be in the same chunks, and have the same winding.
   */
  private drawRun(
    pass: Pass,
    encoder: GPURenderPassEncoder,
    instances: readonly ModelInstance[],
    start: number,
    end: number,
    renderableIndex: number,
  ): number {
    const {instances: arena, instanceBindGroups, skinnedBindGroups} = this.gpu.frameData;
    const renderable = instances[start].renderables[renderableIndex];
    const {primitive: {material, indices}, skin} = renderable;

    const isMirrored = updateModelMatrix(instances[start], renderableIndex);
    const first = arena.allocate();
    const {data, chunkIndex} = arena;
    writeInstance(data, first * INSTANCE_FLOATS, renderable, pass.colorMode);

    let next = start + 1;
    while (
      next < end && !arena.isFull &&
      instances[next].renderables[renderableIndex].skin?.boneChunk === skin?.boneChunk &&
      updateModelMatrix(instances[next], renderableIndex) === isMirrored
    ) {
      writeInstance(data, arena.allocate() * INSTANCE_FLOATS, instances[next].renderables[renderableIndex], pass.colorMode);
      next++;
    }

    encoder.setPipeline(this.pipelines.get(pass, material, isMirrored, skin !== null));
    encoder.setBindGroup(1, skin ? skinnedBindGroups.get(chunkIndex, skin.boneChunk) : instanceBindGroups.get(chunkIndex));
    encoder.drawIndexed(indices.count, next - start, 0, 0, first);
    return next;
  }

  dispose(): void {
    this._isDisposed = true;
    this.pipelines.clear();
  }
}

export {ModelDrawer};
