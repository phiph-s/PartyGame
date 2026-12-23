import { Color3, ShaderLanguage, ShaderMaterial, type Scene } from '@babylonjs/core';
import { gfxEnv } from './env.ts';

/*
 * High/ultra sky: the colors of the plain sky (so the fog still matches), blended smoothly per
 * pixel (no bright ridge at the horizon), plus a sun with halo, bright enough to bloom.
 */

const GLSL_VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}`;

const GLSL_FRAG = `
precision highp float;
varying vec3 vDir;
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 fogColor;
uniform vec3 sunColor;
uniform vec3 sunDir;
void main() {
  vec3 d = normalize(vDir);
  float t = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
  vec3 col = mix(topColor, mix(horizonColor, fogColor, 0.3), smoothstep(-0.12, 0.48, t));
  col = mix(col, fogColor, smoothstep(0.42, 0.56, t));
  float s = max(dot(d, sunDir), 0.0);
  vec3 lin = pow(col, vec3(2.2));
  lin += pow(sunColor, vec3(2.2)) * (smoothstep(0.99915, 0.99955, s) * 7.0 + pow(s, 600.0) * 0.9 + pow(s, 28.0) * 0.12);
  gl_FragColor = vec4(lin, 1.0);
}`;

const WGSL_VERT = `
attribute position : vec3<f32>;
uniform worldViewProjection : mat4x4<f32>;
varying vDir : vec3<f32>;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  vertexOutputs.vDir = vertexInputs.position;
  vertexOutputs.position = uniforms.worldViewProjection * vec4<f32>(vertexInputs.position, 1.0);
}`;

const WGSL_FRAG = `
varying vDir : vec3<f32>;
uniform topColor : vec3<f32>;
uniform horizonColor : vec3<f32>;
uniform fogColor : vec3<f32>;
uniform sunColor : vec3<f32>;
uniform sunDir : vec3<f32>;
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let d = normalize(fragmentInputs.vDir);
  let t = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
  var col = mix(uniforms.topColor, mix(uniforms.horizonColor, uniforms.fogColor, vec3f(0.3)), smoothstep(-0.12, 0.48, t));
  col = mix(col, uniforms.fogColor, smoothstep(0.42, 0.56, t));
  let s = max(dot(d, uniforms.sunDir), 0.0);
  var lin = pow(col, vec3f(2.2));
  lin += pow(uniforms.sunColor, vec3f(2.2)) * (smoothstep(0.99915, 0.99955, s) * 7.0 + pow(s, 600.0) * 0.9 + pow(s, 28.0) * 0.12);
  fragmentOutputs.color = vec4<f32>(lin, 1.0);
}`;

export function createSky(scene: Scene) {
  const wgsl = scene.getEngine().isWebGPU;
  const mat = new ShaderMaterial(
    'gfxSkyMat', scene,
    { vertexSource: wgsl ? WGSL_VERT : GLSL_VERT, fragmentSource: wgsl ? WGSL_FRAG : GLSL_FRAG },
    {
      attributes: ['position'],
      uniforms: ['worldViewProjection', 'topColor', 'horizonColor', 'fogColor', 'sunColor', 'sunDir'],
      shaderLanguage: wgsl ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    },
  );
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  return {
    material: mat,
    apply(fog: Color3) {
      mat.setColor3('topColor', gfxEnv.skyTop);
      mat.setColor3('horizonColor', gfxEnv.skyHorizon);
      mat.setColor3('fogColor', fog);
      mat.setColor3('sunColor', gfxEnv.sunColor);
      mat.setVector3('sunDir', gfxEnv.sunDir);
    },
  };
}
