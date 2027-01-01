import {FORMATS, type FramebufferTextures} from '../gpu/Framebuffer.ts';

/** Declares `gs_Texels`, and how to return it from a fragment shader that draws to a framebuffer */
const createTexelsWgsl = (target: FramebufferTextures): string => {
  const entries = Object.entries(target).map(([name, format]) => ({name, type: FORMATS[format].type}));
  return /* wgsl */`
struct gs_Texels {
${entries.map(({name, type}) => `  ${name}: ${type},`).join('\n')}
}

struct gs_internal_Targets {
${entries.map(({type}, index) => `  @location(${index}) target${index}: ${type},`).join('\n')}
}

fn gs_internal_toTargets(texels: gs_Texels) -> gs_internal_Targets {
  return gs_internal_Targets(${entries.map(({name}) => `texels.${name}`).join(', ')});
}
`;
};

export {createTexelsWgsl};
