import {AssetPack, type AssetImage} from '../asset/AssetPack.ts';
import {warn} from '../log.ts';
import {AccessorReader} from './AccessorReader.ts';
import {AnimationReader} from './AnimationReader.ts';
import {parseContainer, type GltfContainer} from './container.ts';
import {MaterialReader} from './MaterialReader.ts';
import {MeshReader} from './MeshReader.ts';
import {SceneReader} from './SceneReader.ts';
import {at, type Gltf, type GltfImage} from './types.ts';

type GltfLoadOptions = {
  /** Gets a file, if `fetch()` can not. The url is absolute unless the page has no address. */
  readonly loadBinary?: (url: string) => Promise<ArrayBuffer>;
  readonly decodeImage?: (image: Blob) => Promise<ImageBitmap>;
};

/** Extensions that only change how numbers are stored, which AccessorReader reads anyway */
const SUPPORTED_EXTENSIONS: readonly string[] = ['KHR_mesh_quantization'];

const fetchBinary = async (url: string): Promise<ArrayBuffer> => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.arrayBuffer();
};

// keeps the numbers of the file as they are
const decodeBitmap = (image: Blob): Promise<ImageBitmap> => {
  return createImageBitmap(image, {premultiplyAlpha: 'none', colorSpaceConversion: 'none'});
};

const resolveUrl = (uri: string, base: string | undefined): string => {
  return URL.canParse(uri, base) ? new URL(uri, base).href : uri;
};

const isUnsupported = (extension: string): boolean => !SUPPORTED_EXTENSIONS.includes(extension);

const assertSupported = ({extensionsRequired = []}: Gltf): void => {
  const unsupported = extensionsRequired.filter(isUnsupported);
  if (unsupported.length > 0) {
    throw new Error(`it requires extensions that are not supported: ${unsupported.join(', ')}`);
  }
};

/** Names of what the file has but is not drawn */
const findIgnored = ({animations = [], meshes = [], materials = [], extensionsUsed = []}: Gltf): string[] => {
  const primitives = meshes.flatMap((mesh) => mesh.primitives);
  const textureNames = ['normalTexture', 'occlusionTexture', 'emissiveTexture'];
  return [
    ...(animations.some(({samplers}) => samplers.some(({interpolation}) => interpolation === 'CUBICSPLINE'))
      ? ['CUBICSPLINE (animated linearly instead)'] : []),
    ...(primitives.some(({attributes}) => 'JOINTS_1' in attributes) ? ['more than 4 joints for a vertex'] : []),
    ...(primitives.some(({targets}) => targets?.length) ? ['morph targets'] : []),
    ...(primitives.some(({attributes}) => 'COLOR_0' in attributes) ? ['vertex colors'] : []),
    ...textureNames.filter((name) => materials.some((material) => name in material)),
    ...extensionsUsed.filter(isUnsupported),
  ];
};

/** Images for what is not drawn yet, such as normal maps, are not worth loading */
const findUsedImages = ({materials = [], textures = []}: Gltf): Set<number | undefined> => {
  return new Set(materials.map(({pbrMetallicRoughness}) => {
    const index = pbrMetallicRoughness?.baseColorTexture?.index;
    return index === undefined ? undefined : textures[index]?.source;
  }));
};

const readBuffers = (
  {gltf, binary}: GltfContainer,
  loadUri: (uri: string) => Promise<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>[]> => {
  return Promise.all((gltf.buffers ?? []).map(async ({uri}, index) => {
    if (uri !== undefined) {
      return new Uint8Array(await loadUri(uri));
    }
    if (!binary) {
      throw new Error(`buffers[${index}] has no data`);
    }
    return binary;
  }));
};

const readImageBytes = async (
  {uri, bufferView: index}: GltfImage,
  gltf: Gltf,
  buffers: readonly Uint8Array<ArrayBuffer>[],
  loadUri: (uri: string) => Promise<ArrayBuffer>,
): Promise<ArrayBuffer | Uint8Array<ArrayBuffer>> => {
  if (uri !== undefined) {
    return loadUri(uri);
  }
  if (index === undefined) {
    throw new Error('an image has no data');
  }
  const {buffer, byteOffset = 0, byteLength} = at(gltf.bufferViews, index, 'bufferViews');
  return at(buffers, buffer, 'buffers').subarray(byteOffset, byteOffset + byteLength);
};

class GltfLoader {
  /**
   * Loads the default scene of a .gltf or .glb file. \
   * Returns `null` with a warning if the file can not be read or drawn.
   */
  static async load(url: string, options: GltfLoadOptions = {}): Promise<AssetPack | null> {
    try {
      const {pack, ignored} = await GltfLoader.read(url, options);
      if (ignored.length > 0) {
        warn(`${url} is drawn without these, which are not supported yet: ${ignored.join(', ')}`);
      }
      return pack;
    } catch (error) {
      warn(`could not load ${url}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private static async read(
    url: string,
    {loadBinary = fetchBinary, decodeImage = decodeBitmap}: GltfLoadOptions,
  ): Promise<{pack: AssetPack; ignored: string[]}> {
    const fileUrl = resolveUrl(url, globalThis.document?.baseURI);
    const loadUri = (uri: string): Promise<ArrayBuffer> => {
      // the data is inside the uri itself
      return uri.startsWith('data:') ? fetchBinary(uri) : loadBinary(resolveUrl(uri, fileUrl));
    };

    const container = parseContainer(await loadBinary(fileUrl));
    const {gltf} = container;
    assertSupported(gltf);
    const buffers = await readBuffers(container, loadUri);
    const used = findUsedImages(gltf);
    const images = await Promise.all((gltf.images ?? []).map(async (image, index): Promise<AssetImage | null> => {
      if (!used.has(index)) {
        return null;
      }
      const bytes = await readImageBytes(image, gltf, buffers, loadUri);
      return {source: await decodeImage(new Blob([bytes], {type: image.mimeType}))};
    }));

    const materials = new MaterialReader(gltf, images);
    const accessors = new AccessorReader(gltf, buffers);
    const scene = new SceneReader(gltf, accessors, new MeshReader(gltf, accessors, materials));
    const roots = scene.read();
    const animations = new AnimationReader(gltf, accessors, scene.nodes).readAll();
    return {pack: new AssetPack(roots, animations), ignored: findIgnored(gltf)};
  }
}

export {GltfLoader};
export type {GltfLoadOptions};
