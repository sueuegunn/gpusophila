import {AssetPack} from './asset/AssetPack.ts';
import {BoxFactory, type BoxOptions} from './asset/BoxFactory.ts';
import {ModelInstance} from './asset/ModelInstance.ts';
import {Transform} from './asset/Transform.ts';
import type {Camera} from './camera/Camera.ts';
import {PerspectiveCamera, type CameraRoll, type PerspectiveCameraOptions} from './camera/PerspectiveCamera.ts';
import {Color} from './Color.ts';
import type {AmbientOcclusion, DepthPassOptions} from './gpu/AmbientOcclusion.ts';
import type {CanvasTarget, CanvasTargetOptions} from './gpu/CanvasTarget.ts';
import type {ColorMode} from './gpu/colorMode.ts';
import type {Frame} from './gpu/Frame.ts';
import type {
  Framebuffer, FramebufferFormat, FramebufferOptions, FramebufferPassOptions, FramebufferTextures, PictureFramebuffer,
} from './gpu/Framebuffer.ts';
import {GltfLoader, type GltfLoadOptions} from './gltf/GltfLoader.ts';
import {Gpu, type GpuOptions, type GpuRequestOptions} from './gpu/Gpu.ts';
import type {Pass, PassOptions} from './gpu/Pass.ts';
import type {ShadowMap, ShadowMapOptions, ShadowPassOptions} from './gpu/ShadowMap.ts';
import type {Viewport} from './gpu/Viewport.ts';
import {DirectionalLight, type DirectionalLightOptions} from './light/DirectionalLight.ts';
import {ComputeShader, type ComputeOptions, type ComputeShaderOptions} from './shader/ComputeShader.ts';
import type {UniformFields, UniformValues} from './shader/fields.ts';
import {ScreenShader, type RunScreenOptions, type ScreenShaderOptions, type ScreenShaderTarget} from './shader/ScreenShader.ts';
import type {BufferDeclarations, BufferValues, TextureDeclarations, TextureValues} from './shader/ShaderInputs.ts';
import type {StorageBuffer, StorageBufferOptions, StorageFields, StorageItem} from './gpu/StorageBuffer.ts';
import type {ShaderAlphaMode} from './renderer/ModelPipelines.ts';
import {ShaderRenderer, type ShaderCopiesOptions, type ShaderDrawOptions, type ShaderRendererOptions} from './renderer/ShaderRenderer.ts';
import {StandardRenderer} from './renderer/StandardRenderer.ts';

export {
  BoxFactory,
  Color,
  ComputeShader,
  DirectionalLight,
  GltfLoader,
  Gpu,
  PerspectiveCamera,
  ScreenShader,
  ShaderRenderer,
  StandardRenderer,
  Transform,
};

// created by methods, so only their types are public
export type {AmbientOcclusion, AssetPack, CanvasTarget, Frame, Framebuffer, ModelInstance, Pass, ShadowMap, StorageBuffer};

export type {
  BoxOptions,
  BufferDeclarations,
  BufferValues,
  Camera,
  CameraRoll,
  CanvasTargetOptions,
  ColorMode,
  ComputeOptions,
  ComputeShaderOptions,
  DepthPassOptions,
  DirectionalLightOptions,
  FramebufferFormat,
  FramebufferOptions,
  FramebufferPassOptions,
  FramebufferTextures,
  GltfLoadOptions,
  GpuOptions,
  GpuRequestOptions,
  PassOptions,
  PerspectiveCameraOptions,
  PictureFramebuffer,
  RunScreenOptions,
  ScreenShaderOptions,
  ScreenShaderTarget,
  ShaderAlphaMode,
  ShaderCopiesOptions,
  ShaderDrawOptions,
  ShaderRendererOptions,
  ShadowMapOptions,
  ShadowPassOptions,
  StorageBufferOptions,
  StorageFields,
  StorageItem,
  TextureDeclarations,
  TextureValues,
  UniformFields,
  UniformValues,
  Viewport,
};
