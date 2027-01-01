type Chunk = {
  readonly buffer: GPUBuffer;
  readonly bindGroup: GPUBindGroup;
  readonly data: Float32Array<ArrayBuffer>;
  used: number;
};

type FrameArenaOptions = {
  readonly label: string;
  readonly usage: GPUBufferUsageFlags;
  readonly layout: GPUBindGroupLayout;
  /** Bytes from one slot to the next */
  readonly byteStride: number;
  /** Bytes visible from a shader at once. The whole buffer by default. */
  readonly bindingSize?: number;
  readonly slotsPerChunk: number;
};

/**
 * Hands out a new slot for every write within a frame, so that a write never changes what was drawn before. \
 * Everything is sent to the GPU at once by `flush()`, and the buffers are reused in the next frame.
 */
class FrameArena {
  readonly layout: GPUBindGroupLayout;
  private readonly device: GPUDevice;
  private readonly options: FrameArenaOptions;
  private readonly chunks: Chunk[];
  private chunkIndex: number;

  constructor(device: GPUDevice, options: FrameArenaOptions) {
    this.device = device;
    this.options = options;
    this.layout = options.layout;
    this.chunks = [];
    this.chunkIndex = 0;
  }

  /** The chunk that has the slot returned by the last `allocate()` */
  get current(): Chunk {
    return this.chunks[this.chunkIndex];
  }

  /** Whether the next `allocate()` moves to another chunk */
  get isFull(): boolean {
    return this.chunkIndex < this.chunks.length && this.current.used >= this.options.slotsPerChunk;
  }

  /** Returns the index of a new slot in `current`, which may have moved to another chunk */
  allocate(): number {
    if (this.isFull) {
      this.chunkIndex++;
    }
    if (this.chunkIndex >= this.chunks.length) {
      this.chunks.push(this.createChunk());
    }
    return this.current.used++;
  }

  private createChunk(): Chunk {
    const {label, usage, layout, byteStride, bindingSize, slotsPerChunk} = this.options;
    const size = byteStride * slotsPerChunk;
    const buffer = this.device.createBuffer({label, size, usage: usage | GPUBufferUsage.COPY_DST});
    const bindGroup = this.device.createBindGroup({
      label,
      layout,
      entries: [{binding: 0, resource: {buffer, size: bindingSize ?? size}}],
    });
    return {buffer, bindGroup, data: new Float32Array(size / 4), used: 0};
  }

  flush(): void {
    for (const {buffer, data, used} of this.chunks) {
      if (used > 0) {
        this.device.queue.writeBuffer(buffer, 0, data, 0, used * this.options.byteStride / 4);
      }
    }
  }

  reset(): void {
    for (const chunk of this.chunks) {
      chunk.used = 0;
    }
    this.chunkIndex = 0;
  }

  dispose(): void {
    for (const {buffer} of this.chunks) {
      buffer.destroy();
    }
    this.chunks.length = 0;
    this.chunkIndex = 0;
  }
}

export {FrameArena};
