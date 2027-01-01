import type {Gpu} from '../gpu/Gpu.ts';
import {fail} from '../log.ts';

/** Functions that a user writes, which the library calls */
const HOOKS = {
  vertex: {form: 'fn moveVertex(vertex: gs_Vertex) -> gs_Vertex', pattern: /\bfn\s+moveVertex\s*\(\s*\w+\s*:\s*gs_Vertex\s*,?\s*\)\s*->\s*gs_Vertex\b/},
  fragment: {form: 'fn shade(surface: gs_Surface) -> gs_Output', pattern: /\bfn\s+shade\s*\(\s*\w+\s*:\s*gs_Surface\s*,?\s*\)\s*->\s*gs_Output\b/},
} as const;

type HookName = keyof typeof HOOKS;

/** Code that may work now, but would break or conflict when the library gets new features */
const FORBIDDEN: readonly {readonly pattern: RegExp; readonly advice: string}[] = [
  {
    pattern: /@(?:group|binding)\b/,
    advice: 'do not write @group and @binding. The library decides them. Declare what you need in `uniforms`.',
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
    pattern: /\bgs_(?:Vertex|Surface|Output)\s*\(|\bvar\s+\w+\s*:\s*gs_(?:Vertex|Surface|Output)\s*;/,
    advice: 'do not create the structs of the library from nothing, because they may get new members. ' +
      'Copy the argument, or call gs_createOutput(surface), and change only the members that you need.',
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

const describePlace = (name: HookName, code: string, line: number): string => {
  return `the ${name} code, line ${line}:\n  ${code.split('\n')[line - 1]?.trim() ?? ''}\n`;
};

const checkCode = (name: HookName, code: string): void => {
  const blanked = blankComments(code);
  for (const {pattern, advice} of FORBIDDEN) {
    const match = pattern.exec(blanked);
    if (match) {
      const line = blanked.slice(0, match.index).split('\n').length;
      fail(`ShaderRenderer.create(): ${describePlace(name, code, line)}${advice}`);
    }
  }
  const {form, pattern} = HOOKS[name];
  if (!pattern.test(blanked)) {
    fail(`ShaderRenderer.create(): the ${name} code must have a function of this form: ${form}`);
  }
};

type UserCode = {readonly [Name in HookName]?: string};

/** Finds where a line of the whole code is in the code of the user, which comes first in the order of HOOKS */
const describeError = ({vertex, fragment}: UserCode, {lineNum, message}: GPUCompilationMessage): string => {
  const vertexLines = (vertex ?? '').split('\n').length;
  const fragmentLines = (fragment ?? '').split('\n').length;
  if (lineNum <= vertexLines) {
    return describePlace('vertex', vertex ?? '', lineNum) + message;
  }
  if (lineNum <= vertexLines + fragmentLines) {
    return describePlace('fragment', fragment ?? '', lineNum - vertexLines) + message;
  }
  return `the code that the library made from yours: ${message}`;
};

/** Throws at mistakes, which WebGPU would only report to the console while nothing is drawn */
const compile = async ({device}: Gpu, code: string, userCode: UserCode): Promise<GPUShaderModule> => {
  device.pushErrorScope('validation');
  const module = device.createShaderModule({label: 'gpusophila shader renderer', code});
  const scope = device.popErrorScope();
  const [{messages}, error] = await Promise.all([module.getCompilationInfo(), scope]);
  const mistake = messages.find(({type}) => type === 'error');
  if (mistake) {
    fail(`ShaderRenderer.create(): ${describeError(userCode, mistake)}`);
  }
  if (error) {
    fail(`ShaderRenderer.create(): ${error.message}`);
  }
  return module;
};

export {checkCode, compile};
export type {UserCode};
