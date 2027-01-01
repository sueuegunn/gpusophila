import type {Matrix4, Vector2, Vector3, Vector4} from 'mathue';
import type {Color} from '../Color.ts';
import {writeColor, type ColorMode} from '../gpu/colorMode.ts';
import {defineStruct} from '../gpu/struct.ts';
import {fail} from '../log.ts';

/** What to give for each type */
type FieldValueTypes = {
  readonly f32: number;
  readonly vec2f: Vector2;
  readonly vec3f: Vector3;
  readonly vec4f: Vector4;
  readonly mat4x4f: Matrix4;
};

/** `color` is a vec4f in the shader, in the numbers that the pass calculates with */
type UniformValueTypes = FieldValueTypes & {readonly color: Color};

type UniformFields = Readonly<Record<string, keyof UniformValueTypes>>;

type UniformValues<Fields extends UniformFields> = {
  readonly [Name in keyof Fields]: UniformValueTypes[Fields[Name]];
};

const TYPE_NAMES: Readonly<Record<keyof UniformValueTypes, string>> = {
  f32: 'number', vec2f: 'Vector2', vec3f: 'Vector3', vec4f: 'Vector4', mat4x4f: 'Matrix4', color: 'Color',
};

const SIZES = {vec2f: 2, vec3f: 3, vec4f: 4, mat4x4f: 16} as const;

type FieldWriterOptions = {
  /** Name of the struct in WGSL */
  readonly structName: string;
  /** Method that receives the fields, for messages */
  readonly declaredBy: string;
  /** What receives the values, for messages */
  readonly usedBy: string;
  /** Fields of the library, which come first and are not written by `write()` */
  readonly internalFields?: Readonly<Record<string, 'f32'>>;
};

/** Throws at a name that WGSL or the library can not accept */
const checkName = (declaredBy: string, name: string): void => {
  if (!/^[a-zA-Z]\w*$/.test(name) || name.startsWith('gs_')) {
    fail(`${declaredBy}: "${name}" can not be a name in a shader. Use letters, digits and _, and do not begin with gs_.`);
  }
};

/** Values that a user declares by name and type: their layout, and how to write them */
class FieldWriter {
  readonly wgsl: string;
  readonly byteSize: number;
  /** Index in a Float32Array where each field starts */
  readonly offsets: Readonly<Record<string, number>>;
  private readonly names: readonly string[];
  private readonly fields: UniformFields;
  private readonly usedBy: string;

  constructor(fields: UniformFields, {structName, declaredBy, usedBy, internalFields = {}}: FieldWriterOptions) {
    this.names = Object.keys(fields);
    this.fields = fields;
    this.usedBy = usedBy;
    for (const name of this.names) {
      checkName(declaredBy, name);
      if (!(fields[name] in TYPE_NAMES)) {
        fail(`${declaredBy}: ${name} has the unknown type "${fields[name]}". Use one of: ${Object.keys(TYPE_NAMES).join(', ')}`);
      }
    }
    const types = this.names.map((name) => [name, fields[name] === 'color' ? 'vec4f' : fields[name]] as const);
    const {wgsl, byteSize, offsets} = defineStruct(structName, {...internalFields, ...Object.fromEntries(types)});
    this.wgsl = wgsl;
    this.byteSize = byteSize;
    this.offsets = offsets;
  }

  write(out: Float32Array, offset: number, values: Readonly<Record<string, unknown>> | undefined, mode: ColorMode): void {
    for (const name of this.names) {
      this.writeField(out, offset + this.offsets[name], name, values?.[name], mode);
    }
  }

  private writeField(out: Float32Array, start: number, name: string, value: unknown, mode: ColorMode): void {
    const type = this.fields[name];
    if (type === 'f32') {
      out[start] = value as number;
      if (typeof value !== 'number' || Number.isNaN(value)) {
        this.failValue(name, value);
      }
      return;
    }
    if (type === 'color') {
      if (typeof (value as Color | undefined)?.r !== 'number') {
        this.failValue(name, value);
      }
      writeColor(out, start, value as Color, mode);
      return;
    }
    const elements = (value as Vector4 | undefined)?.elements;
    if (elements?.length !== SIZES[type]) {
      this.failValue(name, value);
    }
    for (let i = 0; i < SIZES[type]; i++) {
      out[start + i] = elements![i];
      if (Number.isNaN(out[start + i])) {
        this.failValue(name, value);
      }
    }
  }

  private failValue(name: string, value: unknown): never {
    const actual = value === undefined ? 'missing' : 'not a valid value';
    return fail(`${this.usedBy}.${name} is ${actual}. Give a ${TYPE_NAMES[this.fields[name]]}.`);
  }
}

export {FieldWriter, checkName};
export type {FieldValueTypes, UniformFields, UniformValues};
