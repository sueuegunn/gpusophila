// Shaders as users of the first release write them, which checks that new features do not break them.
// Do NOT edit these to make a check pass. Add new ones instead.
// Together they use every public name that begins with gs_, and every type of uniforms.

const TINTED = {
  uniforms: {offset: 'vec3f', strength: 'f32', tint: 'color'},
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      moved.position += gs_uniforms.offset * gs_uniforms.strength;
      return moved;
    }`,
  fragment: `
    // names that the library also uses inside must not conflict
    struct Instance { color: vec3f }
    fn getSunlight() -> Instance { return Instance(gs_uniforms.tint.rgb); }

    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      output.color = vec4f(getSunlight().color * gs_getLight(surface), surface.color.a);
      return output;
    }`,
} as const;

const LIGHTS = {
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      let difference = gs_getLight(surface) - gs_getAmbient() - gs_getSunlight(surface);
      output.color = vec4f(gs_getAmbient().r, gs_getSunlight(surface).g, abs(difference.b), 1.0);
      return output;
    }`,
} as const;

const VIEW_DIRECTION = {
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      output.color = vec4f(gs_getViewDirection(surface.position) * 0.5 + 0.5, 1.0);
      return output;
    }`,
} as const;

const STRIPED = {
  uniforms: {height: 'f32'},
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      moved.position = vertex.modelPosition + vec3f(0.0, gs_uniforms.height, 0.0);
      moved.normal = normalize(vertex.normal);
      moved.uv = vertex.modelPosition.xy;
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      output.color = vec4f(0.0, 0.0, 0.0, select(0.2, 1.0, surface.uv.x >= 0.0));
      return output;
    }`,
} as const;

const Mark = {color: 'vec3f', x: 'f32'} as const;

const MOVE = {
  uniforms: {step: 'f32'},
  buffers: {marks: {fields: Mark, access: 'write'}},
  code: `
    fn compute(index: u32) {
      marks[index].x += gs_uniforms.step;
    }`,
} as const;

const MARKS = {
  buffers: {marks: {fields: Mark, access: 'read'}},
  alphaMode: 'add',
  vertex: `
    fn moveVertex(vertex: gs_Vertex) -> gs_Vertex {
      var moved = vertex;
      moved.position.x += marks[vertex.copyIndex].x;
      return moved;
    }`,
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      var output = gs_createOutput(surface);
      output.color = vec4f(marks[surface.copyIndex].color, 0.5);
      return output;
    }`,
} as const;

const Scene = {depth: 'r32float', priority: 'r8unorm', place: 'rg16float', color: 'rgba8unorm'} as const;

const RECORD = {
  uniforms: {priority: 'f32'},
  target: Scene,
  fragment: `
    fn write(surface: gs_Surface) -> gs_Texels {
      var texels: gs_Texels;
      texels.depth = surface.depth;
      texels.priority = gs_uniforms.priority / 255.0;
      texels.place = surface.position.xy;
      texels.color = surface.color;
      return texels;
    }`,
} as const;

const GHOST = {
  uniforms: {priority: 'f32'},
  textures: {scene: Scene},
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      let front = gs_read_scene(surface.screenUv);
      if (front.depth < surface.depth) {
        // every other pixel, in a row
        // rounded, because 8 bits do not keep exactly the number that was written
        if (gs_uniforms.priority <= round(front.priority * 255.0) || surface.pixel.x % 2u == 0u) {
          discard;
        }
      }
      return gs_createOutput(surface);
    }`,
} as const;

const READ = {
  textures: {scene: Scene},
  fragment: `
    fn shade(surface: gs_Surface) -> gs_Output {
      let texels = gs_read_scene(surface.screenUv);
      var output = gs_createOutput(surface);
      output.color = vec4f(texels.place.x, texels.priority, texels.color.b, 1.0);
      return output;
    }`,
} as const;

const Picture = {color: 'rgba16float'} as const;

/** Halves, which is seen only if colors brighter than 1 remain */
const SHOW = {
  uniforms: {strength: 'f32'},
  textures: {picture: Picture},
  fragment: `
    fn shade(pixel: gs_Pixel) -> gs_Output {
      var output = gs_createColor(gs_read_picture(pixel.uv).color.rgb);
      output.color = vec4f(output.color.rgb * gs_uniforms.strength, 1.0);
      return output;
    }`,
} as const;

/** The left half is black and the right half is white, in whole pixels */
const HALVES = {
  target: Picture,
  fragment: `
    fn write(pixel: gs_Pixel) -> gs_Texels {
      var texels: gs_Texels;
      texels.color = vec4f(vec3f(select(0.0, 1.0, pixel.pixel.x >= 1u)), 1.0);
      return texels;
    }`,
} as const;

/** The upper half reads a pixel, and the lower half blends its neighbors */
const COMPARE = {
  textures: {picture: Picture},
  fragment: `
    fn shade(pixel: gs_Pixel) -> gs_Output {
      if (pixel.uv.y < 0.5) {
        return gs_createColor(gs_read_picture(pixel.uv).color.rgb);
      }
      return gs_createColor(gs_sample_picture(pixel.uv).color.rgb);
    }`,
} as const;

/** Where a pixel is, by each way to know it */
const PLACE = {
  fragment: `
    fn shade(pixel: gs_Pixel) -> gs_Output {
      let place = (vec2f(pixel.pixel) + 0.5) / pixel.size;
      return gs_createColor(vec3f(pixel.uv, distance(place, pixel.uv) * 100.0));
    }`,
} as const;

export {COMPARE, GHOST, HALVES, LIGHTS, MARKS, MOVE, Mark, PLACE, Picture, READ, RECORD, SHOW, Scene, STRIPED, TINTED, VIEW_DIRECTION};
