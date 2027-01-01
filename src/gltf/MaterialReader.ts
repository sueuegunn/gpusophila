import type {AssetFilter, AssetImage, AssetMaterial, AssetSampler, AssetTexture, AssetWrap} from '../asset/AssetPack.ts';
import {Color} from '../Color.ts';
import {at, type Gltf, type GltfIndex, type GltfSampler} from './types.ts';

const ALPHA_MODES = {OPAQUE: 'opaque', MASK: 'mask', BLEND: 'blend'} as const;

const WRAPS: Readonly<Record<number, AssetWrap>> = {
  10497: 'repeat',
  33071: 'clamp-to-edge',
  33648: 'mirror-repeat',
};

const NEAREST = 9728;

/** [minFilter, mipmapFilter] */
const MIN_FILTERS: Readonly<Record<number, readonly [AssetFilter, AssetSampler['mipmapFilter']]>> = {
  9728: ['nearest', 'none'],
  9729: ['linear', 'none'],
  9984: ['nearest', 'nearest'],
  9985: ['linear', 'nearest'],
  9986: ['nearest', 'linear'],
  9987: ['linear', 'linear'],
};
const SMOOTH = 9987;

const toSampler = ({magFilter, minFilter = SMOOTH, wrapS = 10497, wrapT = 10497}: GltfSampler): AssetSampler => {
  const [min, mipmap] = MIN_FILTERS[minFilter] ?? MIN_FILTERS[SMOOTH];
  return {
    wrapU: WRAPS[wrapS] ?? 'repeat',
    wrapV: WRAPS[wrapT] ?? 'repeat',
    magFilter: magFilter === NEAREST ? 'nearest' : 'linear',
    minFilter: min,
    mipmapFilter: mipmap,
  };
};

class MaterialReader {
  private readonly gltf: Gltf;
  private readonly images: readonly (AssetImage | null)[];
  private readonly materials: Map<GltfIndex | undefined, AssetMaterial>;

  constructor(gltf: Gltf, images: readonly (AssetImage | null)[]) {
    this.gltf = gltf;
    this.images = images;
    this.materials = new Map();
  }

  /** `undefined` is the default material of glTF */
  read(index: GltfIndex | undefined): AssetMaterial {
    let material = this.materials.get(index);
    if (!material) {
      material = this.create(index);
      this.materials.set(index, material);
    }
    return material;
  }

  /** Name of the attribute that has the uv of the texture */
  getUvName(index: GltfIndex | undefined): string {
    const material = index === undefined ? undefined : at(this.gltf.materials, index, 'materials');
    return `TEXCOORD_${material?.pbrMetallicRoughness?.baseColorTexture?.texCoord ?? 0}`;
  }

  private create(index: GltfIndex | undefined): AssetMaterial {
    const material = index === undefined ? {} : at(this.gltf.materials, index, 'materials');
    const {pbrMetallicRoughness = {}, alphaMode = 'OPAQUE', alphaCutoff = 0.5, doubleSided = false} = material;
    const {baseColorFactor = [1, 1, 1, 1], baseColorTexture} = pbrMetallicRoughness;
    return {
      baseColor: Color.linear(...baseColorFactor),
      baseColorTexture: baseColorTexture ? this.createTexture(baseColorTexture.index) : null,
      alphaMode: ALPHA_MODES[alphaMode],
      alphaCutoff,
      doubleSided,
    };
  }

  private createTexture(index: GltfIndex): AssetTexture {
    const {sampler, source} = at(this.gltf.textures, index, 'textures');
    if (source === undefined) {
      throw new Error(`textures[${index}] has no image in a format of plain glTF`);
    }
    const image = at(this.images, source, 'images');
    if (!image) {
      throw new Error(`images[${source}] was not loaded`);
    }
    return {
      image,
      sampler: toSampler(sampler === undefined ? {} : at(this.gltf.samplers, sampler, 'samplers')),
    };
  }
}

export {MaterialReader};
