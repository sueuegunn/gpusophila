import type {Matrix4, Vector2, Vector3, Vector4} from 'mathue';
import type {Color} from '../Color.ts';
import {writeColor, type ColorMode} from '../gpu/colorMode.ts';
import {defineStruct} from '../gpu/struct.ts';
import {fail} from '../log.ts';

/** What to give for each type. `color` is a vec4f in the shader, in the numbers that the pass calculates with. */
type UniformValueTypes = {
  readonly f32: number;
  readonly vec2f: Vector2;
  readonly vec3f: Vector3;
  readonly vec4f: Vector4;
  readonly mat4x4f: Matrix4;
  readonly color: Color;
};

type UniformFields = Readonly<Record<string, keyof UniformValueTypes>>;

type UniformValues<Fields extends UniformFields> = {
  readonly [Name in keyof Fields]: UniformValueTypes[Fields[Name]];
};

const TYPE_NAMES: Readonly<Record<keyof UniformValueTypes, string>> = {
  f32: 'number', vec2f: 'Vector2', vec3f: 'Vector3', vec4f: 'Vector4', mat4x4f: 'Matrix4', color: 'Color',
};

const SIZES = {vec2f: 2, vec3f: 3, vec4f: 4, mat4x4f: 16} as const;

/** The uniforms of a shader: their layout, and how to write them */
class UniformWriter {
  readonly wgsl: string;
  readonly byteSize: number;
  private readonly names: readonly string[];
  private readonly fields: UniformFields;
  private readonly offsets: Readonly<Record<string, number>>;

  constructor(fields: UniformFields) {
    this.names = Object.keys(fields);
    this.fields = fields;
    for (const name of this.names) {
      if (!/^[a-zA-Z]\w*$/.test(name)) {
        fail(`ShaderRenderer.create(): "${name}" can not be the name of a uniform. Use letters, digits and _.`);
      }
      if (!(fields[name] in TYPE_NAMES)) {
        fail(`ShaderRenderer.create(): uniforms.${name} has the unknown type "${fields[name]}". Use one of: ${Object.keys(TYPE_NAMES).join(', ')}`);
      }
    }
    const types = this.names.map((name) => [name, fields[name] === 'color' ? 'vec4f' : fields[name]] as const);
    const {wgsl, byteSize, offsets} = defineStruct('gs_internal_Uniforms', Object.fromEntries(types));
    this.wgsl = `${wgsl}@group(3) @binding(0) var<uniform> gs_uniforms: gs_internal_Uniforms;\n`;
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
    return fail(`shaderRenderer.draw(): uniforms.${name} is ${actual}. Give a ${TYPE_NAMES[this.fields[name]]}.`);
  }
}

export {UniformWriter};
export type {UniformFields, UniformValues, UniformValueTypes};
