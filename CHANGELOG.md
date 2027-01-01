# Changelog

## 0.1.0

The first release. It is an early version, checked only in Chrome on Windows.

- Models: boxes, and glTF (`.gltf`) with skins and animations, which can be blended
- `StandardRenderer` with a directional light, shadows, ambient occlusion and see-through models
- Your own WGSL: `ShaderRenderer` for models, `ScreenShader` for the whole screen and `ComputeShader`, with typed uniforms, buffers and textures
- Framebuffers for any use, and passes that draw into them
- No memory allocations in `draw()`
- A guide for people and AIs in `docs/guide.md`, which is in the package
