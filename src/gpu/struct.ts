// size and alignment in bytes, from the WGSL specification
const TYPES = {
  f32: {size: 4, align: 4},
  vec2f: {size: 8, align: 8},
  vec3f: {size: 12, align: 16},
  vec4f: {size: 16, align: 16},
  mat3x3f: {size: 48, align: 16},
  mat4x4f: {size: 64, align: 16},
} as const;

type StructFields = Readonly<Record<string, keyof typeof TYPES>>;

type Struct<Fields extends StructFields> = {
  readonly wgsl: string;
  readonly byteSize: number;
  /** Index in a Float32Array where each field starts */
  readonly offsets: {readonly [Name in keyof Fields]: number};
};

/** The largest minUniformBufferOffsetAlignment that WebGPU allows */
const UNIFORM_BYTE_STRIDE = 256;

const alignUp = (value: number, align: number): number => Math.ceil(value / align) * align;

/** Declares a layout once, for both TypeScript and WGSL */
const defineStruct = <const Fields extends StructFields>(name: string, fields: Fields): Struct<Fields> => {
  const offsets: Record<string, number> = {};
  const lines: string[] = [];
  let end = 0;
  let structAlign = 4;
  for (const [field, type] of Object.entries(fields)) {
    const {size, align} = TYPES[type];
    const start = alignUp(end, align);
    offsets[field] = start / 4;
    lines.push(`  ${field}: ${type},`);
    end = start + size;
    structAlign = Math.max(structAlign, align);
  }
  return {
    wgsl: `struct ${name} {\n${lines.join('\n')}\n}\n`,
    byteSize: alignUp(end, structAlign),
    offsets: offsets as Struct<Fields>['offsets'],
  };
};

export {UNIFORM_BYTE_STRIDE, alignUp, defineStruct};
