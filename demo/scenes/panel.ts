import type {AssetPack} from '../../src/index.ts';
import {loadMesh, type MeshOptions} from './mesh.ts';

/** A double-sided square of 2x2 that faces z */
const loadPanel = (material: Omit<MeshOptions, 'positions' | 'uvs'>): Promise<AssetPack | null> => loadMesh({
  ...material,
  positions: [-1, -1, 0, 1, -1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1, 1, 0],
  uvs: [0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0],
});

export {loadPanel};
