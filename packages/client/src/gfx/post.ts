import {
  Constants, Effect, Matrix, PostProcess, ShaderLanguage, ShaderStore, SSAO2RenderingPipeline, Vector2, Vector3, type Camera, type Scene,
} from '@babylonjs/core';
import { gfxEnv } from './env.ts';

/*
 * Ultra post-processing that has to run before the tonemapping pipeline: screen space ambient
 * occlusion (contact shading in corners, under props and crowns) and sun shafts, a radial blur
 * of everything brighter than the sky around the sun disk, so trees and towers cut rays into it.
 */

ShaderStore.ShadersStoreWGSL['gfxRaysFragmentShader'] = `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
uniform sunPos: vec2f;
uniform sunTint: vec3f;
uniform aspect: f32;
uniform strength: f32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let uv = fragmentInputs.vUV;
  let base = textureSampleLevel(textureSampler, textureSamplerSampler, uv, 0.0);
  var sum = 0.0;
  if (uniforms.strength > 0.0) {
    let delta = (uniforms.sunPos - uv) / 40.0;
    var p = uv + delta * fract(sin(dot(uv, vec2f(12.9898, 78.233))) * 43758.5453);
    var decay = 1.0;
    for (var i = 0; i < 40; i++) {
      let c = textureSampleLevel(textureSampler, textureSamplerSampler, p, 0.0).rgb;
      let near = 1.0 - smoothstep(0.0, 0.45, length((p - uniforms.sunPos) * vec2f(uniforms.aspect, 1.0)));
      sum += min(max(dot(c, vec3f(0.33)) - 0.9, 0.0), 3.0) * near * decay;
      decay *= 0.965;
      p += delta;
    }
  }
  fragmentOutputs.color = vec4f(base.rgb + uniforms.sunTint * sum / 40.0 * uniforms.strength, base.a);
}`;

Effect.ShadersStore['gfxRaysFragmentShader'] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 sunPos;
uniform vec3 sunTint;
uniform float aspect;
uniform float strength;
void main() {
  vec4 base = texture2D(textureSampler, vUV);
  float sum = 0.0;
  if (strength > 0.0) {
    vec2 delta = (sunPos - vUV) / 40.0;
    vec2 p = vUV + delta * fract(sin(dot(vUV, vec2(12.9898, 78.233))) * 43758.5453);
    float decay = 1.0;
    for (int i = 0; i < 40; i++) {
      vec3 c = texture2D(textureSampler, p).rgb;
      float near = 1.0 - smoothstep(0.0, 0.45, length((p - sunPos) * vec2(aspect, 1.0)));
      sum += min(max(dot(c, vec3(0.33)) - 0.9, 0.0), 3.0) * near * decay;
      decay *= 0.965;
      p += delta;
    }
  }
  gl_FragColor = vec4(base.rgb + sunTint * sum / 40.0 * strength, base.a);
}`;

/** call before the DefaultRenderingPipeline; `attach` every later camera before adding it there */
export function createUltraPost(scene: Scene, cameras: Camera[]) {
  const ssao = new SSAO2RenderingPipeline('ssao', scene, { ssaoRatio: 0.75, blurRatio: 1 }, [], true);
  ssao.radius = 0.7;
  ssao.totalStrength = 1.25;
  ssao.base = 0.05;
  ssao.samples = 16;
  ssao.maxZ = 90;
  ssao.minZAspect = 0.2;
  ssao.expensiveBlur = true;
  ssao.textureSamples = 4;

  const proj = new Matrix(), at = new Vector3(), forward = new Vector3();
  const attach = (camera: Camera) => {
    scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline('ssao', camera);
    const wgsl = scene.getEngine().isWebGPU;
    const rays = new PostProcess('gfxRays', 'gfxRays', {
      uniforms: ['sunPos', 'sunTint', 'aspect', 'strength'],
      size: 1, camera, textureType: Constants.TEXTURETYPE_HALF_FLOAT,
      shaderLanguage: wgsl ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    });
    const screen = new Vector2();
    rays.onApplyObservable.add((effect) => {
      camera.getDirectionToRef(Vector3.Forward(), forward);
      const facing = Vector3.Dot(forward, gfxEnv.sunDir);
      at.copyFrom(camera.globalPosition).addInPlace(gfxEnv.sunDir.scale(100));
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), proj);
      Vector3.TransformCoordinatesToRef(at, proj, at);
      screen.set(at.x * 0.5 + 0.5, at.y * 0.5 + 0.5);
      // fade out when the sun leaves the screen
      const off = Math.max(0, Math.abs(screen.x - 0.5) - 0.5, Math.abs(screen.y - 0.5) - 0.5);
      effect.setVector2('sunPos', screen);
      effect.setColor3('sunTint', gfxEnv.sunColor);
      effect.setFloat('aspect', scene.getEngine().getAspectRatio(camera));
      effect.setFloat('strength', facing > 0.05 ? Math.max(0, 1 - off * 2.5) * Math.min(1, facing * 2) * 0.9 : 0);
    });
    return rays;
  };
  const passes = new Map<Camera, PostProcess>();
  const add = (camera: Camera) => passes.set(camera, attach(camera));
  for (const c of cameras) add(c);
  return { attach: add, passes };
}
