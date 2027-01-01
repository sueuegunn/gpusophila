import {AssetPack} from './asset/AssetPack.ts';
import {BoxFactory, type BoxOptions} from './asset/BoxFactory.ts';
import {ModelInstance} from './asset/ModelInstance.ts';
import {Transform} from './asset/Transform.ts';
import type {Camera} from './camera/Camera.ts';
import {PerspectiveCamera, type CameraRoll, type PerspectiveCameraOptions} from './camera/PerspectiveCamera.ts';
import {Color} from './Color.ts';
import type {CanvasTarget, CanvasTargetOptions} from './gpu/CanvasTarget.ts';
import type {ColorMode} from './gpu/colorMode.ts';
import type {Frame} from './gpu/Frame.ts';
import {GltfLoader, type GltfLoadOptions} from './gltf/GltfLoader.ts';
import {Gpu, type GpuOptions, type GpuRequestOptions} from './gpu/Gpu.ts';
import type {Pass, PassOptions} from './gpu/Pass.ts';
import type {ShadowMap, ShadowMapOptions, ShadowPassOptions} from './gpu/ShadowMap.ts';
import type {Viewport} from './gpu/Viewport.ts';
import {DirectionalLight, type DirectionalLightOptions} from './light/DirectionalLight.ts';
import {ShaderRenderer, type ShaderDrawOptions, type ShaderRendererOptions} from './renderer/ShaderRenderer.ts';
import {StandardRenderer} from './renderer/StandardRenderer.ts';
import type {UniformFields, UniformValues} from './renderer/uniforms.ts';

export {
  BoxFactory,
  Color,
  DirectionalLight,
  GltfLoader,
  Gpu,
  PerspectiveCamera,
  ShaderRenderer,
  StandardRenderer,
  Transform,
};

// created by methods, so only their types are public
export type {AssetPack, CanvasTarget, Frame, ModelInstance, Pass, ShadowMap};

export type {
  BoxOptions,
  Camera,
  CameraRoll,
  CanvasTargetOptions,
  ColorMode,
  DirectionalLightOptions,
  GltfLoadOptions,
  GpuOptions,
  GpuRequestOptions,
  PassOptions,
  PerspectiveCameraOptions,
  ShaderDrawOptions,
  ShaderRendererOptions,
  ShadowMapOptions,
  ShadowPassOptions,
  UniformFields,
  UniformValues,
  Viewport,
};
