import type {Gpu} from '../gpu/Gpu.ts';
import {fail} from '../log.ts';

/** Functions that a user writes, which the library calls */
const HOOKS = {
  vertex: {form: 'fn moveVertex(vertex: gs_Vertex) -> gs_Vertex', pattern: /\bfn\s+moveVertex\s*\(\s*\w+\s*:\s*gs_Vertex\s*,?\s*\)\s*->\s*gs_Vertex\b/},
  fragment: {form: 'fn shade(surface: gs_Surface) -> gs_Output', pattern: /\bfn\s+shade\s*\(\s*\w+\s*:\s*gs_Surface\s*,?\s*\)\s*->\s*gs_Output\b/},
  write: {form: 'fn write(surface: gs_Surface) -> gs_Texels', pattern: /\bfn\s+write\s*\(\s*\w+\s*:\s*gs_Surface\s*,?\s*\)\s*->\s*gs_Texels\b/},
  screenShade: {form: 'fn shade(pixel: gs_Pixel) -> gs_Output', pattern: /\bfn\s+shade\s*\(\s*\w+\s*:\s*gs_Pixel\s*,?\s*\)\s*->\s*gs_Output\b/},
  screenWrite: {form: 'fn write(pixel: gs_Pixel) -> gs_Texels', pattern: /\bfn\s+write\s*\(\s*\w+\s*:\s*gs_Pixel\s*,?\s*\)\s*->\s*gs_Texels\b/},
  compute: {form: 'fn compute(index: u32)', pattern: /\bfn\s+compute\s*\(\s*\w+\s*:\s*u32\s*,?\s*\)\s*\{/},
} as const;

/** Kinds of code that a user gives, in the order that they are joined */
const CODE_NAMES = ['vertex', 'fragment', 'compute'] as const;

type CodeName = typeof CODE_NAMES[number];

/** Code that may work now, but would break or conflict when the library gets new features */
const FORBIDDEN: readonly {readonly pattern: RegExp; readonly advice: string}[] = [
  {
    pattern: /@(?:group|binding)\b/,
    advice: 'do not write @group and @binding. The library decides them. Declare what you need in `uniforms`, `buffers` or `textures`.',
  },
  {
    pattern: /\bgs_internal_\w*/,
    advice: 'names that begin with gs_internal_ may change at any time. Use those listed in docs/guide.md.',
  },
  {
    pattern: /\b(?:fn|struct|alias|const|override|let|var(?:\s*<[^>]*>)?)\s+gs_\w*/,
    advice: 'names that begin with gs_ belong to the library. Use another name.',
  },
  {
    pattern: /\bgs_(?:Vertex|Surface|Pixel|Output)\s*\(|\bvar\s+\w+\s*:\s*gs_(?:Vertex|Surface|Pixel|Output)\s*;/,
    advice: 'do not create the structs of the library from nothing, because they may get new members. ' +
      'Copy the argument, or call gs_createOutput(surface) or gs_createColor(color), and change only the members that you need.',
  },
  {
    pattern: /\boverride\b/,
    advice: 'do not use override, which nothing can give a value to. Use const, or declare it in `uniforms`.',
  },
];

/** Replaces comments with spaces, which keeps the positions of everything else */
const blankComments = (code: string): string => {
  return code.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
};

const describePlace = (name: CodeName, code: string, line: number): string => {
  return `the ${name} code, line ${line}:\n  ${code.split('\n')[line - 1]?.trim() ?? ''}\n`;
};

const checkCode = (owner: string, name: CodeName, code: string, hook: keyof typeof HOOKS = name): void => {
  const blanked = blankComments(code);
  for (const {pattern, advice} of FORBIDDEN) {
    const match = pattern.exec(blanked);
    if (match) {
      const line = blanked.slice(0, match.index).split('\n').length;
      fail(`${owner}.create(): ${describePlace(name, code, line)}${advice}`);
    }
  }
  const {form, pattern} = HOOKS[hook];
  if (!pattern.test(blanked)) {
    fail(`${owner}.create(): the ${name} code must have a function of this form: ${form}`);
  }
};

type UserCode = {readonly [Name in CodeName]?: string | undefined};

/** The code of the user comes first, so that its line numbers are easy to find */
const joinCode = (userCode: UserCode, libraryCode: string): string => {
  return [...CODE_NAMES.flatMap((name) => userCode[name] ?? []), libraryCode].join('\n');
};

/** Finds where a line of the joined code is in the code of the user */
const describeError = (userCode: UserCode, {lineNum, message}: GPUCompilationMessage): string => {
  let line = lineNum;
  for (const name of CODE_NAMES) {
    const code = userCode[name];
    const lines = code === undefined ? 0 : code.split('\n').length;
    if (code !== undefined && line <= lines) {
      return describePlace(name, code, line) + message;
    }
    line -= lines;
  }
  return `the code that the library made from yours: ${message}`;
};

/** Throws at mistakes, which WebGPU would only report to the console while nothing is drawn */
const compile = async ({device}: Gpu, owner: string, userCode: UserCode, libraryCode: string): Promise<GPUShaderModule> => {
  device.pushErrorScope('validation');
  const module = device.createShaderModule({label: `gpusophila ${owner}`, code: joinCode(userCode, libraryCode)});
  const scope = device.popErrorScope();
  const [{messages}, error] = await Promise.all([module.getCompilationInfo(), scope]);
  const mistake = messages.find(({type}) => type === 'error');
  if (mistake) {
    fail(`${owner}.create(): ${describeError(userCode, mistake)}`);
  }
  if (error) {
    fail(`${owner}.create(): ${error.message}`);
  }
  return module;
};

export {checkCode, compile};
export type {UserCode};
