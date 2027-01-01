import type {FrameArena} from './FrameArena.ts';

const MAX_CHUNKS = 2 ** 15;

/** Bind groups that show chunks of one or two arenas. Each is made once, because the chunks are reused in every frame. */
class ArenaBindGroups {
  readonly layout: GPUBindGroupLayout;
  private readonly device: GPUDevice;
  private readonly arenas: readonly FrameArena[];
  private readonly bindGroups: Map<number, GPUBindGroup>;

  /** The binding numbers follow the order of the arenas */
  constructor(device: GPUDevice, layout: GPUBindGroupLayout, arenas: readonly FrameArena[]) {
    this.device = device;
    this.layout = layout;
    this.arenas = arenas;
    this.bindGroups = new Map();
  }

  /** Receives the index of a chunk for each arena */
  get(first: number, second = 0): GPUBindGroup {
    const key = second * MAX_CHUNKS + first;
    let bindGroup = this.bindGroups.get(key);
    if (!bindGroup) {
      bindGroup = this.create([first, second]);
      this.bindGroups.set(key, bindGroup);
    }
    return bindGroup;
  }

  private create(chunkIndexes: readonly number[]): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'gpusophila frame data',
      layout: this.layout,
      entries: this.arenas.map((arena, binding) => ({binding, resource: arena.getBinding(chunkIndexes[binding])})),
    });
  }
}

export {ArenaBindGroups};
