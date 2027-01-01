type Chunk = {
  readonly buffer: GPUBuffer;
  readonly data: Float32Array<ArrayBuffer>;
  readonly slots: number;
  used: number;
};

type FrameArenaOptions = {
  readonly label: string;
  readonly usage: GPUBufferUsageFlags;
  /** Bytes from one slot to the next */
  readonly byteStride: number;
  /** Bytes visible from a shader at once. The whole buffer by default. */
  readonly bindingSize?: number;
  readonly slotsPerChunk: number;
};

/**
 * Hands out new slots for every write within a frame, so that a write never changes what was drawn before. \
 * Everything is sent to the GPU at once by `flush()`, and the buffers are reused in the next frame.
 */
class FrameArena {
  private readonly device: GPUDevice;
  private readonly options: FrameArenaOptions;
  private readonly chunks: Chunk[];
  private _chunkIndex: number;

  constructor(device: GPUDevice, options: FrameArenaOptions) {
    this.device = device;
    this.options = options;
    this.chunks = [];
    this._chunkIndex = 0;
  }

  /** Index of the chunk that has the slots returned by the last `allocate()` */
  get chunkIndex(): number {
    return this._chunkIndex;
  }

  /** Data of the chunk that has the slots returned by the last `allocate()` */
  get data(): Float32Array<ArrayBuffer> {
    return this.chunks[this._chunkIndex].data;
  }

  /** Whether the next `allocate()` moves to another chunk */
  get isFull(): boolean {
    return this._chunkIndex < this.chunks.length && !this.hasRoom(1);
  }

  /** Returns the index of the first of new consecutive slots, which may be in another chunk than before */
  allocate(count = 1): number {
    while (this._chunkIndex < this.chunks.length && !this.hasRoom(count)) {
      this._chunkIndex++;
    }
    if (this._chunkIndex >= this.chunks.length) {
      this.chunks.push(this.createChunk(Math.max(this.options.slotsPerChunk, count)));
    }
    const chunk = this.chunks[this._chunkIndex];
    const first = chunk.used;
    chunk.used += count;
    return first;
  }

  private hasRoom(count: number): boolean {
    const {used, slots} = this.chunks[this._chunkIndex];
    return used + count <= slots;
  }

  private createChunk(slots: number): Chunk {
    const {label, usage, byteStride} = this.options;
    const size = byteStride * slots;
    const buffer = this.device.createBuffer({label, size, usage: usage | GPUBufferUsage.COPY_DST});
    return {buffer, data: new Float32Array(size / 4), slots, used: 0};
  }

  /** What a bind group needs to show a chunk to a shader */
  getBinding(chunkIndex: number): GPUBufferBinding {
    const {buffer} = this.chunks[chunkIndex];
    return {buffer, size: this.options.bindingSize ?? buffer.size};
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
    this._chunkIndex = 0;
  }

  dispose(): void {
    for (const {buffer} of this.chunks) {
      buffer.destroy();
    }
    this.chunks.length = 0;
    this._chunkIndex = 0;
  }
}

export {FrameArena};
