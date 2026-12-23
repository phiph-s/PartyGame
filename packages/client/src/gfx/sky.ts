import { Color3, ShaderLanguage, ShaderMaterial, type Scene } from '@babylonjs/core';
import { gfxEnv } from './env.ts';

/*
 * High/ultra sky: the same horizon gradient as the plain sky (so the fog still matches), plus a
 * sun with halo (bright enough to bloom and throw shafts) and slowly drifting high clouds.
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
uniform float time;
uniform float wisps;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec3 d = normalize(vDir);
  float t = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
  vec3 col = mix(topColor, horizonColor, clamp(t / 0.47, 0.0, 1.0));
  col = mix(col, fogColor, clamp((t - 0.47) / 0.06, 0.0, 1.0));
  if (wisps > 0.0 && d.y > 0.0) {
    vec2 p = d.xz / (d.y + 0.16) * vec2(1.1, 2.6) + vec2(time * 0.011, time * 0.004);
    float n = 0.0, a = 0.55;
    for (int i = 0; i < 5; i++) { n += noise(p) * a; p = p * 2.07 + vec2(n * 1.3, 4.1); a *= 0.5; }
    float c = smoothstep(0.5, 0.9, n) * smoothstep(0.03, 0.3, d.y) * wisps;
    col = mix(col, mix(vec3(1.0), sunColor, 0.45), c * 0.6);
  }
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
uniform time : f32;
uniform wisps : f32;
fn hash(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * 0.1031);
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn noise(x: vec2f) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), f.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let d = normalize(fragmentInputs.vDir);
  let t = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
  var col = mix(uniforms.topColor, uniforms.horizonColor, clamp(t / 0.47, 0.0, 1.0));
  col = mix(col, uniforms.fogColor, clamp((t - 0.47) / 0.06, 0.0, 1.0));
  if (uniforms.wisps > 0.0 && d.y > 0.0) {
    var p = d.xz / (d.y + 0.16) * vec2f(1.1, 2.6) + vec2f(uniforms.time * 0.011, uniforms.time * 0.004);
    var n = 0.0;
    var a = 0.55;
    for (var i = 0; i < 5; i++) { n += noise(p) * a; p = p * 2.07 + vec2f(n * 1.3, 4.1); a *= 0.5; }
    let c = smoothstep(0.5, 0.9, n) * smoothstep(0.03, 0.3, d.y) * uniforms.wisps;
    col = mix(col, mix(vec3f(1.0), uniforms.sunColor, 0.45), c * 0.6);
  }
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
      uniforms: ['worldViewProjection', 'topColor', 'horizonColor', 'fogColor', 'sunColor', 'sunDir', 'time', 'wisps'],
      shaderLanguage: wgsl ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
    },
  );
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  return {
    material: mat,
    apply(fog: Color3, clouds: boolean) {
      mat.setColor3('topColor', gfxEnv.skyTop);
      mat.setColor3('horizonColor', gfxEnv.skyHorizon);
      mat.setColor3('fogColor', fog);
      mat.setColor3('sunColor', gfxEnv.sunColor);
      mat.setVector3('sunDir', gfxEnv.sunDir);
      mat.setFloat('wisps', clouds ? 1 : 0.35);
    },
    update() { mat.setFloat('time', gfxEnv.time); },
  };
}
