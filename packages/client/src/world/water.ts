import { Color3, MeshBuilder, ShaderLanguage, ShaderMaterial, Vector2, VertexBuffer, type Scene, type Vector3 } from '@babylonjs/core';
import { fancy } from '../gfx/quality.ts';

/*
 * Low-poly water:
 *  - Gerstner-ish sine waves in the vertex shader on a coarse grid
 *  - flat facets from screen-space derivatives (no normal attribute needed)
 *  - per-vertex "shore depth" baked on the CPU from the terrain height function
 *    -> shallow/deep color + animated shore foam without a depth texture
 *  - fresnel sky reflection + sharp sun glint
 * Written once in WGSL (WebGPU) and once in GLSL (WebGL2 fallback).
 */

const WAVES = /* shared math, kept identical in both languages */ `
  h = sin(p.x * 0.31 + t * 1.05) * 0.16
    + sin(p.z * 0.43 - t * 1.25) * 0.13
    + sin((p.x + p.z) * 0.77 + t * 1.9) * 0.05
    + sin((p.x - p.z) * 1.3 - t * 2.6) * 0.025;`;

const GLSL_VERT = `
precision highp float;
attribute vec3 position;
attribute float shoreDepth;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float time;
varying vec3 vWorld;
varying float vDepth;
void main() {
  vec4 wp = world * vec4(position, 1.0);
  vec3 p = wp.xyz;
  float t = time;
  float h;
  ${WAVES}
  // waves calm down in very shallow water
  h *= mix(0.35, 1.0, clamp(shoreDepth / 1.5, 0.0, 1.0));
  p.y += h;
  vWorld = p;
  vDepth = shoreDepth;
  gl_Position = viewProjection * vec4(p, 1.0);
}`;

/*
 * High/ultra: fine ripples (gradient of two drifting noise layers) bend the facet normal, the sky
 * is mirrored along the reflected ray and the sun glitters on the ripple crests.
 */
const RIPPLE_GLSL = `
float rHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
/** value noise gradient */
vec2 rGrad(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = rHash(i), b = rHash(i + vec2(1.0, 0.0)), c = rHash(i + vec2(0.0, 1.0)), d = rHash(i + vec2(1.0, 1.0));
  return du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx);
}`;

const RIPPLE_WGSL = `
fn rHash(p: vec2f) -> f32 {
  var q = fract(vec3f(p.xyx) * 0.1031);
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn rGrad(x: vec2f) -> vec2f {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = rHash(i);
  let b = rHash(i + vec2f(1.0, 0.0));
  let c = rHash(i + vec2f(0.0, 1.0));
  let d = rHash(i + vec2f(1.0, 1.0));
  return du * (vec2f(b - a, c - a) + (a - b - c + d) * u.yx);
}`;

const GLSL_FRAG = `
precision highp float;
varying vec3 vWorld;
varying float vDepth;
uniform vec3 cameraPosition;
uniform float time;
uniform vec3 sunDir;
uniform vec3 shallowColor;
uniform vec3 deepColor;
uniform vec3 skyColor;
uniform vec3 fogColor;
uniform vec2 fogRange;
${fancy ? RIPPLE_GLSL + 'uniform vec3 skyTopColor;\nuniform vec3 sunColor;' : ''}
void main() {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (n.y < 0.0) n = -n;
  vec3 v = normalize(cameraPosition - vWorld);
  float depthT = clamp(vDepth / 3.5, 0.0, 1.0);
  vec3 col = mix(shallowColor, deepColor, depthT);
  col *= 0.72 + 0.38 * max(dot(n, sunDir), 0.0);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
${fancy ? `
  float far = clamp(1.0 - length(cameraPosition - vWorld) / 120.0, 0.12, 1.0);
  vec2 g = rGrad(vWorld.xz * 1.15 + vec2(time * 0.55, time * 0.3)) + rGrad(vWorld.xz * 2.7 - vec2(time * 0.45, -time * 0.7)) * 0.6;
  n = normalize(n + vec3(-g.x, 0.0, -g.y) * 0.16 * far);
  vec3 r = reflect(-v, n);
  vec3 mirrored = mix(skyColor, skyTopColor, smoothstep(0.0, 0.3, r.y));
  fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  col = mix(col, mirrored, clamp(0.05 + fres * 0.62, 0.0, 0.62));
  float rs = max(dot(r, sunDir), 0.0);
  col += sunColor * (pow(rs, 700.0) * 9.0 + pow(rs, 60.0) * 0.22);` : `
  col = mix(col, skyColor, fres * 0.45);
  vec3 hv = normalize(sunDir + v);
  col += vec3(1.0, 0.95, 0.85) * pow(max(dot(n, hv), 0.0), 120.0) * 1.6;`}
  float wob = sin(time * 1.7 + vWorld.x * 0.6 + vWorld.z * 0.45) * 0.12;
  float foam = 1.0 - smoothstep(0.08, 0.42, vDepth + wob);
  col = mix(col, vec3(0.97, 0.99, 1.0), foam);
  float alpha = max(mix(0.62, 0.94, depthT), foam);
  float f = clamp((length(cameraPosition - vWorld) - fogRange.x) / (fogRange.y - fogRange.x), 0.0, 1.0);
  col = mix(col, fogColor, f);
  gl_FragColor = vec4(col, alpha);
}`;

const WGSL_VERT = `
#include<sceneUboDeclaration>
#include<meshUboDeclaration>
attribute position : vec3<f32>;
attribute shoreDepth : f32;
uniform time : f32;
varying vWorld : vec3<f32>;
varying vDepth : f32;
@vertex
fn main(input : VertexInputs) -> FragmentInputs {
  let wp = mesh.world * vec4<f32>(vertexInputs.position, 1.0);
  var p = wp.xyz;
  let t = uniforms.time;
  var h : f32;
  ${WAVES}
  h = h * mix(0.35, 1.0, clamp(vertexInputs.shoreDepth / 1.5, 0.0, 1.0));
  p.y = p.y + h;
  vertexOutputs.vWorld = p;
  vertexOutputs.vDepth = vertexInputs.shoreDepth;
  vertexOutputs.position = scene.viewProjection * vec4<f32>(p, 1.0);
}`;

const WGSL_FRAG = `
#include<sceneUboDeclaration>
varying vWorld : vec3<f32>;
varying vDepth : f32;
uniform time : f32;
uniform sunDir : vec3<f32>;
uniform shallowColor : vec3<f32>;
uniform deepColor : vec3<f32>;
uniform skyColor : vec3<f32>;
uniform fogColor : vec3<f32>;
uniform fogRange : vec2<f32>;
${fancy ? RIPPLE_WGSL + '\nuniform skyTopColor : vec3<f32>;\nuniform sunColor : vec3<f32>;' : ''}
@fragment
fn main(input : FragmentInputs) -> FragmentOutputs {
  let w = fragmentInputs.vWorld;
  var n = normalize(cross(dpdx(w), dpdy(w)));
  if (n.y < 0.0) { n = -n; }
  let cam = scene.vEyePosition.xyz;
  let v = normalize(cam - w);
  let depthT = clamp(fragmentInputs.vDepth / 3.5, 0.0, 1.0);
  var col = mix(uniforms.shallowColor, uniforms.deepColor, depthT);
  col = col * (0.72 + 0.38 * max(dot(n, uniforms.sunDir), 0.0));
  let fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);
${fancy ? `
  let far = clamp(1.0 - length(cam - w) / 120.0, 0.12, 1.0);
  let g = rGrad(w.xz * 1.15 + vec2f(uniforms.time * 0.55, uniforms.time * 0.3)) + rGrad(w.xz * 2.7 - vec2f(uniforms.time * 0.45, -uniforms.time * 0.7)) * 0.6;
  n = normalize(n + vec3<f32>(-g.x, 0.0, -g.y) * 0.16 * far);
  let r = reflect(-v, n);
  let mirrored = mix(uniforms.skyColor, uniforms.skyTopColor, smoothstep(0.0, 0.3, r.y));
  col = mix(col, mirrored, clamp(0.05 + pow(1.0 - max(dot(n, v), 0.0), 4.0) * 0.62, 0.0, 0.62));
  let rs = max(dot(r, uniforms.sunDir), 0.0);
  col = col + uniforms.sunColor * (pow(rs, 700.0) * 9.0 + pow(rs, 60.0) * 0.22);` : `
  col = mix(col, uniforms.skyColor, fres * 0.45);
  let hv = normalize(uniforms.sunDir + v);
  col = col + vec3<f32>(1.0, 0.95, 0.85) * pow(max(dot(n, hv), 0.0), 120.0) * 1.6;`}
  let wob = sin(uniforms.time * 1.7 + w.x * 0.6 + w.z * 0.45) * 0.12;
  let foam = 1.0 - smoothstep(0.08, 0.42, fragmentInputs.vDepth + wob);
  col = mix(col, vec3<f32>(0.97, 0.99, 1.0), foam);
  let alpha = max(mix(0.62, 0.94, depthT), foam);
  let f = clamp((length(cam - w) - uniforms.fogRange.x) / (uniforms.fogRange.y - uniforms.fogRange.x), 0.0, 1.0);
  col = mix(col, uniforms.fogColor, f);
  fragmentOutputs.color = vec4<f32>(col, alpha);
}`;

export interface WaterOptions {
  sunDir: Vector3; // pointing towards the sun
  shallow: Color3;
  deep: Color3;
  sky: Color3;
  /** high/ultra only */
  skyTop: Color3;
  sunColor: Color3;
  fog: Color3;
  fogStart: number;
  fogEnd: number;
  /** ground height (shore depth = how far below y = 0 it is) */
  ground: (x: number, z: number) => number;
}

export function createWater(scene: Scene, o: WaterOptions) {
  const size = 600, subdiv = 200;
  const mesh = MeshBuilder.CreateGround('water', { width: size, height: size, subdivisions: subdiv, updatable: false }, scene);
  const pos = mesh.getVerticesData(VertexBuffer.PositionKind)!;
  const depth = new Float32Array(pos.length / 3);
  const bake = (ground: WaterOptions['ground']) => {
    for (let i = 0; i < depth.length; i++) depth[i] = Math.max(0, -ground(pos[i * 3], pos[i * 3 + 2]));
    mesh.setVerticesData('shoreDepth', depth, true, 1);
  };
  bake(o.ground);

  const wgsl = scene.getEngine().isWebGPU;
  const uniforms = ['time', 'sunDir', 'shallowColor', 'deepColor', 'skyColor', 'fogColor', 'fogRange', ...(fancy ? ['skyTopColor', 'sunColor'] : [])];
  const mat = new ShaderMaterial(
    'waterMat',
    scene,
    { vertexSource: wgsl ? WGSL_VERT : GLSL_VERT, fragmentSource: wgsl ? WGSL_FRAG : GLSL_FRAG },
    wgsl
      ? { attributes: ['position', 'shoreDepth'], uniforms, uniformBuffers: ['Scene', 'Mesh'], needAlphaBlending: true, shaderLanguage: ShaderLanguage.WGSL }
      : { attributes: ['position', 'shoreDepth'], uniforms: ['world', 'viewProjection', 'cameraPosition', ...uniforms], needAlphaBlending: true },
  );
  mat.backFaceCulling = false;
  const apply = (o: WaterOptions) => {
    mat.setVector3('sunDir', o.sunDir);
    mat.setColor3('shallowColor', o.shallow);
    mat.setColor3('deepColor', o.deep);
    mat.setColor3('skyColor', o.sky);
    if (fancy) { mat.setColor3('skyTopColor', o.skyTop); mat.setColor3('sunColor', o.sunColor); }
    mat.setColor3('fogColor', o.fog);
    mat.setVector2('fogRange', new Vector2(o.fogStart, o.fogEnd));
  };
  apply(o);
  mat.setFloat('time', 0);
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true; // waves move vertices outside the static bounds
  mesh.freezeWorldMatrix();

  let t = 0;
  return {
    mesh,
    /** new map: shore depth from its ground + its colors */
    configure(o: WaterOptions) { bake(o.ground); apply(o); },
    update(dt: number) {
      t += dt;
      mat.setFloat('time', t);
    },
  };
}
