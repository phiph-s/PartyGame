import { SSAO2RenderingPipeline, type AbstractMesh, type Camera, type Scene } from '@babylonjs/core';

/*
 * Ultra: screen space ambient occlusion (contact shading in corners, under props and crowns). It
 * has to come before the tonemapping pipeline on every camera.
 */

/**
 * Kept out of the depth pass: wind-blown cards (it doesn't move them: ghost shading) and the
 * viewmodel (hands and gun float right in front of the camera: dark halos on the world behind).
 */
const NO_DEPTH = new Set(['grass', 'flowers', 'leaves']);
const inDepth = (m: AbstractMesh) => !NO_DEPTH.has(m.name) && m.renderingGroupId === 0;

/** call before the DefaultRenderingPipeline; `attach` every later camera before adding it there */
export function createAmbientOcclusion(scene: Scene, cameras: Camera[]) {
  const ssao = new SSAO2RenderingPipeline('ssao', scene, { ssaoRatio: 1, blurRatio: 0.5 }, [], true);
  ssao.radius = 1.0;
  ssao.totalStrength = 1.3;
  ssao.base = 0.08;
  ssao.samples = 48;
  ssao.maxZ = 90;
  ssao.minZAspect = 0.2;
  ssao.expensiveBlur = true;
  ssao.textureSamples = 4;

  const gbuffer = scene.geometryBufferRenderer?.getGBuffer();
  if (gbuffer) {
    const list: AbstractMesh[] = [];
    gbuffer.getCustomRenderList = (_layer, meshes, length) => {
      list.length = 0;
      const all = meshes ?? scene.getActiveMeshes().data;
      const n = meshes ? length : scene.getActiveMeshes().length;
      for (let i = 0; i < n; i++) if (inDepth(all[i] as AbstractMesh)) list.push(all[i] as AbstractMesh);
      return list;
    };
  }

  const attach = (camera: Camera) => { scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline('ssao', camera); };
  for (const c of cameras) attach(c);
  return { attach };
}
