import {Matrix4} from 'mathue';
import type {Camera} from '../camera/Camera.ts';
import {fail} from '../log.ts';
import type {CanvasTarget} from './CanvasTarget.ts';
import type {Framebuffer} from './Framebuffer.ts';
import {fitTexture} from './fitTexture.ts';
import type {Gpu} from './Gpu.ts';
import {RAW_FORMAT, RESULT_FORMAT} from './OcclusionPipelines.ts';
import {OcclusionStruct} from './occlusionWgsl.ts';
import {UNIFORM_BYTE_STRIDE} from './struct.ts';

type DepthPassOptions = {
  readonly target: AmbientOcclusion;
  /** The same as that of the pass that uses the result */
  readonly camera: Camera;
  /** How far things darken each other, in the world. About the size of the corners that should be dark. */
  readonly radius: number;
  /** 0 has no effect, and more than 1 is darker than usual. 1 by default. */
  readonly strength?: number;
};

const OCCLUSION_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

/** How much of the ambient light reaches each pixel of a canvas, estimated from the depth around it */
class AmbientOcclusion {
  /** @internal */
  readonly gpu: Gpu;
  /** @internal */
  readonly screen: CanvasTarget;
  /** @internal From the world to the clip space whose depth is 1 at near and 0 at far, which keeps far things accurate */
  readonly reversed: Matrix4;

  private readonly viewProjection: Matrix4;
  private readonly inverse: Matrix4;
  private readonly offsets: [number];
  private radius: number;
  private strength: number;
  private depth: GPUTexture | null;
  private raw: GPUTexture | null;
  private result: GPUTexture | null;
  private _resultView: GPUTextureView | null;
  private bindGroups: {readonly raw: GPUBindGroup; readonly blur: GPUBindGroup}[];
  private _isDisposed: boolean;

  /** @internal */
  constructor(gpu: Gpu, screen: CanvasTarget) {
    if (screen.gpu !== gpu) {
      fail('createAmbientOcclusion(): the canvas target was created by another Gpu. Create it with the same Gpu.');
    }
    this.gpu = gpu;
    this.screen = screen;
    this.reversed = Matrix4.identity();
    this.viewProjection = Matrix4.identity();
    this.inverse = Matrix4.identity();
    this.offsets = [0];
    this.radius = this.strength = 0;
    this.depth = this.raw = this.result = this._resultView = null;
    this.bindGroups = [];
    this._isDisposed = false;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /** @internal `null` if nothing was calculated */
  get resultView(): GPUTextureView | null {
    return this._resultView;
  }

  /** @internal Decides what the next picture is of */
  look(viewProjection: Matrix4, {radius, strength = 1}: DepthPassOptions): void {
    if (!(radius > 0 && radius < Infinity)) {
      fail(`beginDepthPass(): radius is ${radius}, but it must be more than 0.`);
    }
    if (!(strength >= 0 && strength < Infinity)) {
      fail(`beginDepthPass(): strength is ${strength}, but it must be 0 or more.`);
    }
    this.radius = radius;
    this.strength = strength;
    this.viewProjection.copy(viewProjection);
    const {elements: e} = this.reversed.copy(viewProjection);
    for (let column = 0; column < 4; column++) {
      e[column * 4 + 2] = e[column * 4 + 3] - e[column * 4 + 2];
    }
    if (!this.inverse.copy(this.reversed).invert()) {
      fail('beginDepthPass(): the matrix of the camera can not be inverted.');
    }
  }

  /** @internal Throws if the result does not fit what a pass draws */
  assertFits({screen, pixels}: CanvasTarget | Framebuffer, viewProjection: Matrix4, isWhole: boolean): void {
    if (screen !== this.screen) {
      fail('beginPass(): the occlusion was created for another canvas target.');
    }
    if (!isWhole) {
      fail('beginPass(): the occlusion covers the whole canvas, so it can not be used with a viewport.');
    }
    const {canvas: {width, height}} = screen;
    if (pixels.width !== width || pixels.height !== height) {
      fail('beginPass(): the occlusion has the size of the canvas, so it can not be used with a framebuffer whose scale is not 1.');
    }
    if (!this.result) {
      fail('beginPass(): nothing was drawn for the occlusion. Draw with frame.beginDepthPass() before this pass.');
    }
    const isSame = this.viewProjection.elements.every((value, i) => value === viewProjection.elements[i]);
    if (!isSame || this.result.width !== width || this.result.height !== height) {
      fail('beginPass(): the camera or the size of the canvas has changed since the occlusion was drawn. Draw it again with the same camera.');
    }
  }

  /** @internal Follows the size of the canvas, and returns what to draw the depth to */
  createAttachments(): GPURenderPassDescriptor {
    this.fit();
    return {
      label: 'gpusophila depth pass',
      colorAttachments: [],
      depthStencilAttachment: {view: this.depth!.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store'},
    };
  }

  private fit(): void {
    const {gpu: {device}, screen: {canvas: {width, height}}} = this;
    const label = 'gpusophila occlusion';
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const result = fitTexture(device, this.result, {label, width, height, format: RESULT_FORMAT, usage});
    if (result === this.result) {
      return;
    }
    this.result = result;
    this._resultView = result.createView();
    this.depth = fitTexture(device, this.depth, {label, width, height, format: OCCLUSION_DEPTH_FORMAT, usage});
    this.raw = fitTexture(device, this.raw, {label, width: Math.ceil(width / 2), height: Math.ceil(height / 2), format: RAW_FORMAT, usage});
    this.bindGroups = [];
  }

  /** @internal Must be called after the depth was drawn */
  calculate(encoder: GPUCommandEncoder, eye: Float32Array): void {
    const {occlusionPipelines: {raw, blur}} = this.gpu;
    const {raw: rawGroup, blur: blurGroup} = this.bindGroups[this.writeUniforms(eye)] ??= this.createBindGroups();
    this.drawOver(encoder, this.raw!, raw.pipeline, rawGroup);
    this.drawOver(encoder, this.result!, blur.pipeline, blurGroup);
  }

  /** Returns the index of the chunk */
  private writeUniforms(eye: Float32Array): number {
    const {uniforms: arena} = this.gpu.frameData;
    const {offsets} = OcclusionStruct;
    this.offsets[0] = arena.allocate() * UNIFORM_BYTE_STRIDE;
    const start = this.offsets[0] / 4;
    const {data} = arena;
    data.set(this.reversed.elements, start + offsets.viewProjection);
    data.set(this.inverse.elements, start + offsets.inverse);
    data.set(eye, start + offsets.eye);
    data[start + offsets.radius] = this.radius;
    data[start + offsets.strength] = this.strength;
    return arena.chunkIndex;
  }

  private createBindGroups(): {readonly raw: GPUBindGroup; readonly blur: GPUBindGroup} {
    const {gpu: {device, frameData: {uniforms: arena}, occlusionPipelines: {raw, blur}}} = this;
    const label = 'gpusophila occlusion';
    const entries: GPUBindGroupEntry[] = [
      {binding: 0, resource: {...arena.getBinding(arena.chunkIndex), size: OcclusionStruct.byteSize}},
      {binding: 1, resource: this.depth!.createView()},
    ];
    return {
      raw: device.createBindGroup({label, layout: raw.layout, entries}),
      blur: device.createBindGroup({label, layout: blur.layout, entries: [...entries, {binding: 2, resource: this.raw!.createView()}]}),
    };
  }

  private drawOver(encoder: GPUCommandEncoder, texture: GPUTexture, pipeline: GPURenderPipeline, bindGroup: GPUBindGroup): void {
    const pass = encoder.beginRenderPass({
      label: 'gpusophila occlusion',
      colorAttachments: [{view: texture.createView(), loadOp: 'clear', storeOp: 'store'}],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup, this.offsets);
    pass.draw(3);
    pass.end();
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    if (this.gpu.hasFrame) {
      fail('AmbientOcclusion.dispose(): a frame is in progress. Call it after frame.submit().');
    }
    this._isDisposed = true;
    this.gpu.forget(this);
    this.depth?.destroy();
    this.raw?.destroy();
    this.result?.destroy();
  }
}

export {AmbientOcclusion, OCCLUSION_DEPTH_FORMAT};
export type {DepthPassOptions};
