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

export {LIGHTS, MARKS, MOVE, Mark, STRIPED, TINTED, VIEW_DIRECTION};
