import type {Gltf} from './types.ts';

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BINARY_CHUNK = 0x004e4942;
const HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;

type GltfContainer = {
  readonly gltf: Gltf;
  /** The buffer inside a .glb file */
  readonly binary: Uint8Array<ArrayBuffer> | null;
};

const parseJson = (bytes: Uint8Array): Gltf => {
  const gltf = JSON.parse(new TextDecoder().decode(bytes)) as Gltf;
  const version = gltf.asset?.version;
  if (!version?.startsWith('2.')) {
    throw new Error(`its version is ${version}, but only glTF 2.0 is supported`);
  }
  return gltf;
};

const parseGlb = (file: ArrayBuffer): GltfContainer => {
  const view = new DataView(file);
  const end = Math.min(view.getUint32(8, true), file.byteLength);
  let json: Uint8Array | null = null;
  let binary: Uint8Array<ArrayBuffer> | null = null;
  let offset = HEADER_BYTES;
  while (offset + CHUNK_HEADER_BYTES <= end) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const chunk = new Uint8Array(file, offset + CHUNK_HEADER_BYTES, length);
    if (type === JSON_CHUNK) {
      json ??= chunk;
    } else if (type === BINARY_CHUNK) {
      binary ??= chunk;
    }
    offset += CHUNK_HEADER_BYTES + length;
  }
  if (!json) {
    throw new Error('the .glb file has no JSON');
  }
  return {gltf: parseJson(json), binary};
};

/** Reads both .gltf and .glb, which are told apart by the content and not by the name */
const parseContainer = (file: ArrayBuffer): GltfContainer => {
  const isGlb = file.byteLength >= HEADER_BYTES && new DataView(file).getUint32(0, true) === GLB_MAGIC;
  return isGlb ? parseGlb(file) : {gltf: parseJson(new Uint8Array(file)), binary: null};
};

export {parseContainer};
export type {GltfContainer};
