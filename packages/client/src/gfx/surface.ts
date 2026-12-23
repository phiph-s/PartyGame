import {
  MaterialPluginBase, RegisterMaterialPlugin, ShaderLanguage, StandardMaterial, type AbstractEngine, type Material,
  type MaterialDefines, type Scene, type SubMesh, type UniformBuffer,
} from '@babylonjs/core';
import { gfxEnv } from './env.ts';

/*
 * High/ultra surface shading, plugged into every StandardMaterial as it is created (so new arenas,
 * turrets, props get it without knowing about it):
 *  - procedural grain and small bumps (object space, wood streaks on brown vertex colors)
 *  - sun highlight, sky reflection (metal on grey parts of held items) and a fresnel rim light
 * How strong each is depends on the material's name, see LOOKS.
 */

interface Look {
  detail: number; bump: number;
  gloss: number; shine: number;
  reflect: number; rim: number;
  /** grey vertex colors reflect like metal */
  metal: number;
}

const look = (l: Partial<Look>): Look => ({ detail: 0, bump: 0, gloss: 0, shine: 32, reflect: 0, rim: 0, metal: 0, ...l });
const GROUND = look({ detail: 1, bump: 1, gloss: 0.12, shine: 24, reflect: 0.03, rim: 0.1 });
const GOLD = look({ gloss: 1.4, shine: 90, reflect: 0.55, rim: 0.3, metal: 1 });
const LOOKS: Record<string, Look | null> = {
  static: GROUND,
  arenaMat: GROUND,
  fig: look({ gloss: 0.5, shine: 48, reflect: 0.08, rim: 0.55 }),
  eye: look({ gloss: 1.6, shine: 220, reflect: 0.25 }),
  vmHands: look({ gloss: 0.45, shine: 40, reflect: 0.06, rim: 0.4 }),
  heldMat: look({ detail: 0.4, gloss: 1.3, shine: 60, reflect: 0.12, rim: 0.4, metal: 1 }),
  veh: look({ gloss: 1.2, shine: 140, reflect: 0.22, rim: 0.35 }),
  vehDark: look({ gloss: 0.3, shine: 24, rim: 0.1 }),
  gold: GOLD,
  coinMat: GOLD,
  dropGold: GOLD,
  dieMat: look({ gloss: 1, shine: 120, reflect: 0.14, rim: 0.3 }),
  snowBall: look({ detail: 0.5, bump: 0.6, gloss: 0.4, shine: 60, rim: 0.45 }),
  tagMat: null,
  numMat: null,
  skyMat: null,
  cloudMat: null,
  grassMat: null,
  foliage: look({ detail: 0.8, gloss: 0.18, shine: 18, rim: 0.3 }),
  leaf: look({ gloss: 0.35, shine: 30, rim: 0.2 }),
};
const DEFAULT = look({ detail: 0.5, bump: 0.3, gloss: 0.2, shine: 40, reflect: 0.05, rim: 0.15 });

const UNIFORMS: [string, number, string][] = [
  ['gfxLookA', 4, 'vec4'], ['gfxLookB', 4, 'vec4'], ['gfxSunDir', 3, 'vec3'], ['gfxSunColor', 3, 'vec3'],
  ['gfxSkyTop', 3, 'vec3'], ['gfxSkyHorizon', 3, 'vec3'], ['gfxGround', 3, 'vec3'],
];

const WGSL_FUNCS = `
fn gfxHash(p: vec3f) -> f32 {
  var q = fract(p * 0.3183099 + vec3f(0.71, 0.113, 0.419));
  q = q * 17.0;
  return fract(q.x * q.y * q.z * (q.x + q.y + q.z));
}
fn gfxNoise(x: vec3f) -> f32 {
  let i = floor(x);
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(gfxHash(i), gfxHash(i + vec3f(1.0, 0.0, 0.0)), f.x), mix(gfxHash(i + vec3f(0.0, 1.0, 0.0)), gfxHash(i + vec3f(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(gfxHash(i + vec3f(0.0, 0.0, 1.0)), gfxHash(i + vec3f(1.0, 0.0, 1.0)), f.x), mix(gfxHash(i + vec3f(0.0, 1.0, 1.0)), gfxHash(i + vec3f(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}`;

const GLSL_FUNCS = `
float gfxHash(vec3 p) {
  vec3 q = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  q *= 17.0;
  return fract(q.x * q.y * q.z * (q.x + q.y + q.z));
}
float gfxNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(gfxHash(i), gfxHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(gfxHash(i + vec3(0.0, 1.0, 0.0)), gfxHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(gfxHash(i + vec3(0.0, 0.0, 1.0)), gfxHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(gfxHash(i + vec3(0.0, 1.0, 1.0)), gfxHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}`;

/** fragment code shared by both languages; `T` declares a variable, `E` is the eye position */
function fragment(wgsl: boolean) {
  const f = wgsl ? 'let' : 'float', v3 = wgsl ? 'let' : 'vec3', vf = wgsl ? 'var' : 'float';
  const u = wgsl ? 'uniforms.' : '', inp = wgsl ? 'fragmentInputs.' : '';
  const vec3 = wgsl ? 'vec3f' : 'vec3';
  const eye = wgsl ? 'scene.vEyePosition.xyz' : 'vEyePosition.xyz';
  const select = (c: string, a: string, b: string) => (wgsl ? `select(${b}, ${a}, ${c})` : `(${c} ? ${a} : ${b})`);
  return {
    diffuse: `
#ifdef GFX_SURFACE
${v3} gfxP = ${inp}vGfxPos;
${f} gfxFine = 1.0 - smoothstep(9.0, 34.0, length(${eye} - ${inp}vPositionW));
${v3} gfxC = baseColor.rgb;
${f} gfxMax = max(gfxC.r, max(gfxC.g, gfxC.b));
${f} gfxSat = (gfxMax - min(gfxC.r, min(gfxC.g, gfxC.b))) / max(gfxMax, 0.001);
#ifdef GFX_DETAIL
{
  ${f} broad = gfxNoise(gfxP * 1.3) - 0.5;
  ${f} fine = (gfxNoise(gfxP * 9.0) - 0.5) * gfxFine;
  ${vf} k = broad * 0.15 + fine * 0.085;
  if (gfxC.r > gfxC.g * 1.22 && gfxC.g > gfxC.b * 1.18 && gfxC.r < 0.87) {
    ${v3} stretch = ${select('abs(normalW.y) > 0.6', `${vec3}(1.5, 13.0, 13.0)`, `${vec3}(13.0, 1.3, 13.0)`)};
    k = broad * 0.1 + (gfxNoise(gfxP * stretch) - 0.5) * 0.34 * gfxFine;
  }
  baseColor = ${wgsl ? 'vec4f' : 'vec4'}(baseColor.rgb * (1.0 + k * ${u}gfxLookA.x), baseColor.a);
}
#endif
#endif`,
    normal: `
#if defined(GFX_SURFACE) && defined(GFX_DETAIL)
if (${u}gfxLookA.y > 0.0 && gfxFine > 0.0) {
  ${v3} q = gfxP * 3.4;
  ${f} h0 = gfxNoise(q);
  ${v3} grad = ${vec3}(gfxNoise(q + ${vec3}(0.35, 0.0, 0.0)) - h0, gfxNoise(q + ${vec3}(0.0, 0.35, 0.0)) - h0, gfxNoise(q + ${vec3}(0.0, 0.0, 0.35)) - h0);
  normalW = normalize(normalW - (grad - normalW * dot(grad, normalW)) * (0.22 * ${u}gfxLookA.y * gfxFine * gfxFine));
}
#endif`,
    fog: `
#ifdef GFX_SURFACE
{
  ${v3} N = normalW;
  ${v3} V = viewDirectionW;
  ${v3} L = ${u}gfxSunDir;
  ${f} ndv = clamp(dot(N, V), 0.0, 1.0);
  ${f} fres = pow(1.0 - ndv, 4.0);
  // is this pixel in the sun? (diffuseBase = hemisphere + shadowed sun + point lights)
  ${f} sun = smoothstep(0.34, 0.62, dot(diffuseBase, ${vec3}(0.333))) * step(0.02, dot(N, L));
  ${v3} R = reflect(-V, N);
  ${vf} metal = 0.0;
  if (${u}gfxLookB.z > 0.0) { metal = (1.0 - smoothstep(0.18, 0.4, gfxSat)) * ${u}gfxLookB.z; }
  ${f} refl = ${u}gfxLookB.x * (0.3 + 0.7 * fres) + metal * (0.28 + 0.4 * fres);
  ${v3} sky = mix(mix(${u}gfxGround, ${u}gfxSkyHorizon, smoothstep(-0.25, 0.05, R.y)), ${u}gfxSkyTop, smoothstep(0.05, 0.75, R.y));
  // metals tint what they mirror (dark ones keep a little of the plain sky)
  ${v3} tint = mix(${vec3}(1.0), baseColor.rgb * 1.7 + ${vec3}(0.28), clamp(metal + ${select(`${u}gfxLookB.z > 0.0`, '1.0', '0.0')} * gfxSat, 0.0, 1.0));
  ${v3} rgb = mix(color.rgb, sky * tint, clamp(refl, 0.0, 0.85));
  ${f} spec = pow(max(dot(N, normalize(L + V)), 0.0), ${u}gfxLookA.w) * ${u}gfxLookA.z * sun;
  ${f} glint = pow(max(dot(R, L), 0.0), 160.0) * (${u}gfxLookB.x + metal) * sun * 3.0;
  ${f} rim = fres * ${u}gfxLookB.y * (0.45 + 0.55 * clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  color = ${wgsl ? 'vec4f' : 'vec4'}(rgb + ${u}gfxSunColor * (spec + glint) + ${u}gfxSkyHorizon * rim * 0.55, color.a);
}
#endif`,
  };
}

class SurfacePlugin extends MaterialPluginBase {
  private look: Look;

  constructor(material: Material, l: Look) {
    super(material, 'GfxSurface', 200, { GFX_SURFACE: false, GFX_DETAIL: false });
    this.look = l;
    this._enable(true);
  }

  getClassName() { return 'GfxSurfacePlugin'; }
  isCompatible() { return true; }

  prepareDefines(defines: MaterialDefines) {
    const m = this._material as StandardMaterial;
    const on = !m.disableLighting;
    defines['GFX_SURFACE'] = on;
    defines['GFX_DETAIL'] = on && this.look.detail > 0 && !m.diffuseTexture;
  }

  getUniforms() {
    return { ubo: UNIFORMS.map(([name, size, type]) => ({ name, size, type })) };
  }

  bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh) {
    const l = this.look;
    ubo.updateFloat4('gfxLookA', l.detail, l.bump, l.gloss, l.shine);
    ubo.updateFloat4('gfxLookB', l.reflect, l.rim, l.metal, 0);
    ubo.updateVector3('gfxSunDir', gfxEnv.sunDir);
    ubo.updateColor3('gfxSunColor', gfxEnv.sunColor);
    ubo.updateColor3('gfxSkyTop', gfxEnv.skyTop);
    ubo.updateColor3('gfxSkyHorizon', gfxEnv.skyHorizon);
    ubo.updateColor3('gfxGround', gfxEnv.ground);
  }

  getCustomCode(type: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> {
    const wgsl = language === ShaderLanguage.WGSL;
    if (type === 'vertex') {
      return {
        CUSTOM_VERTEX_DEFINITIONS: wgsl ? 'varying vGfxPos : vec3f;' : 'varying vec3 vGfxPos;',
        CUSTOM_VERTEX_MAIN_END: wgsl ? 'vertexOutputs.vGfxPos = positionUpdated;' : 'vGfxPos = positionUpdated;',
      };
    }
    const code = fragment(wgsl);
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: (wgsl ? 'varying vGfxPos : vec3f;\n' + WGSL_FUNCS : 'varying vec3 vGfxPos;\n' + GLSL_FUNCS),
      CUSTOM_FRAGMENT_UPDATE_DIFFUSE: code.diffuse,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: code.normal,
      CUSTOM_FRAGMENT_BEFORE_FOG: code.fog,
    };
  }
}

/** call before the first material is created */
export function registerSurfaceShading() {
  RegisterMaterialPlugin('GfxSurface', (material) => {
    if (!(material instanceof StandardMaterial)) return null;
    const l = material.name in LOOKS ? LOOKS[material.name] : DEFAULT;
    return l ? new SurfacePlugin(material, l) : null;
  });
}
