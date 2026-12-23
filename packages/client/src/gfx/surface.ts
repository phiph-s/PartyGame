import {
  MaterialPluginBase, RegisterMaterialPlugin, ShaderLanguage, StandardMaterial, type AbstractEngine, type Material,
  type MaterialDefines, type Scene, type SubMesh, type UniformBuffer,
} from '@babylonjs/core';
import { gfxEnv } from './env.ts';

/*
 * High/ultra surface shading, plugged into every StandardMaterial as it is created (so new arenas,
 * turrets, props get it without knowing about it). Surfaces stay one flat color per polygon; only
 * light and material add to them: a sun highlight, the sky mirrored in glossy and metallic parts
 * and a fresnel rim. How strong each is depends on the material's name, see LOOKS.
 */

interface Look {
  /** sun highlight strength and tightness (high shine = smooth, small highlight) */
  gloss: number; shine: number;
  /** sky reflection */
  reflect: number;
  /** fresnel rim light */
  rim: number;
  /** grey vertex colors reflect like metal */
  metal: number;
}

const look = (l: Partial<Look>): Look => ({ gloss: 0, shine: 32, reflect: 0, rim: 0, metal: 0, ...l });
const GROUND = look({ gloss: 0.1, shine: 14, reflect: 0.02, rim: 0.1 });
const GOLD = look({ gloss: 1.4, shine: 90, reflect: 0.55, rim: 0.3, metal: 1 });
const LOOKS: Record<string, Look | null> = {
  static: GROUND,
  arenaMat: GROUND,
  fig: look({ gloss: 0.5, shine: 48, reflect: 0.08, rim: 0.55 }),
  eye: look({ gloss: 1.6, shine: 220, reflect: 0.25 }),
  vmHands: look({ gloss: 0.45, shine: 40, reflect: 0.06, rim: 0.4 }),
  heldMat: look({ gloss: 0.8, shine: 48, reflect: 0.12, rim: 0.3, metal: 1 }),
  veh: look({ gloss: 1.2, shine: 140, reflect: 0.22, rim: 0.35 }),
  vehDark: look({ gloss: 0.3, shine: 24, rim: 0.1 }),
  gold: GOLD,
  coinMat: GOLD,
  dropGold: GOLD,
  dieMat: look({ gloss: 1, shine: 120, reflect: 0.14, rim: 0.3 }),
  snowBall: look({ gloss: 0.4, shine: 60, rim: 0.45 }),
  foliage: look({ gloss: 0.18, shine: 18, rim: 0.3 }),
  leaf: look({ gloss: 0.35, shine: 30, rim: 0.2 }),
  tagMat: null,
  numMat: null,
  skyMat: null,
  cloudMat: null,
  grassMat: null,
};
const DEFAULT = look({ gloss: 0.2, shine: 40, reflect: 0.05, rim: 0.15 });

const UNIFORMS: [string, number, string][] = [
  ['gfxLookA', 4, 'vec4'], ['gfxSunDir', 3, 'vec3'], ['gfxSunColor', 3, 'vec3'],
  ['gfxSkyTop', 3, 'vec3'], ['gfxSkyHorizon', 3, 'vec3'], ['gfxGround', 3, 'vec3'], ['gfxMetal', 1, 'float'],
];

/** the fragment code, shared by both languages */
function shading(wgsl: boolean) {
  const f = wgsl ? 'let' : 'float', v3 = wgsl ? 'let' : 'vec3', vf = wgsl ? 'var' : 'float';
  const u = wgsl ? 'uniforms.' : '';
  const vec3 = wgsl ? 'vec3f' : 'vec3';
  return `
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
  ${f} hi = max(baseColor.r, max(baseColor.g, baseColor.b));
  ${f} sat = (hi - min(baseColor.r, min(baseColor.g, baseColor.b))) / max(hi, 0.001);
  ${vf} metal = 0.0;
  ${vf} tinted = 0.0;
  if (${u}gfxMetal > 0.0) {
    metal = (1.0 - smoothstep(0.18, 0.4, sat)) * ${u}gfxMetal;
    tinted = clamp(metal + sat, 0.0, 1.0);
  }
  ${f} refl = ${u}gfxLookA.z * (0.3 + 0.7 * fres) + metal * (0.26 + 0.4 * fres);
  ${v3} sky = mix(mix(${u}gfxGround, ${u}gfxSkyHorizon, smoothstep(-0.45, 0.2, R.y)), ${u}gfxSkyTop, smoothstep(0.0, 0.9, R.y));
  // metals tint what they mirror (dark ones keep a little of the plain sky)
  ${v3} tint = mix(${vec3}(1.0), baseColor.rgb * 1.7 + ${vec3}(0.28), tinted);
  ${v3} rgb = mix(color.rgb, sky * tint, clamp(refl, 0.0, 0.85));
  ${f} spec = pow(max(dot(N, normalize(L + V)), 0.0), ${u}gfxLookA.y) * ${u}gfxLookA.x * sun;
  ${f} glint = pow(max(dot(R, L), 0.0), 90.0) * (${u}gfxLookA.z + metal) * sun * 2.0;
  ${f} rim = fres * ${u}gfxLookA.w * (0.45 + 0.55 * clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  color = ${wgsl ? 'vec4f' : 'vec4'}(rgb + ${u}gfxSunColor * (spec + glint) + ${u}gfxSkyHorizon * rim * 0.55, color.a);
}
#endif`;
}

class SurfacePlugin extends MaterialPluginBase {
  private look: Look;

  constructor(material: Material, l: Look) {
    super(material, 'GfxSurface', 200, { GFX_SURFACE: false });
    this.look = l;
    this._enable(true);
  }

  getClassName() { return 'GfxSurfacePlugin'; }
  isCompatible() { return true; }

  prepareDefines(defines: MaterialDefines) {
    defines['GFX_SURFACE'] = !(this._material as StandardMaterial).disableLighting;
  }

  getUniforms() {
    return { ubo: UNIFORMS.map(([name, size, type]) => ({ name, size, type })) };
  }

  bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh) {
    const l = this.look;
    ubo.updateFloat4('gfxLookA', l.gloss, l.shine, l.reflect, l.rim);
    ubo.updateFloat('gfxMetal', l.metal);
    ubo.updateVector3('gfxSunDir', gfxEnv.sunDir);
    ubo.updateColor3('gfxSunColor', gfxEnv.sunColor);
    ubo.updateColor3('gfxSkyTop', gfxEnv.skyTop);
    ubo.updateColor3('gfxSkyHorizon', gfxEnv.skyHorizon);
    ubo.updateColor3('gfxGround', gfxEnv.ground);
  }

  getCustomCode(type: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> {
    return type === 'vertex' ? {} : { CUSTOM_FRAGMENT_BEFORE_FOG: shading(language === ShaderLanguage.WGSL) };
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
