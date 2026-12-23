import {
  MaterialPluginBase, ShaderLanguage, Vector3, type AbstractEngine, type AbstractMesh, type Material, type Scene, type SubMesh,
  type UniformBuffer,
} from '@babylonjs/core';
import type { ItemId } from '@party/shared/items.ts';
import { gfxEnv } from './env.ts';
import { ultra } from './quality.ts';

/*
 * High/ultra shader effects on whatever is in your hand (and on the same models held by others):
 * guns glow hot after firing and have a light sweeping over the metal, the magnet crackles, the
 * swap wand swirls plasma, the meteor staff burns, the die shimmers, ...
 *
 * Some effects need extra geometry (sparks, shards, embers). Those are extra boxes merged into the
 * model and animated in the vertex shader; the vertex color's alpha says what a vertex is.
 */

/** vertex alpha: a part that glows / orbits the effect center / rises from it / crackles */
export const FX_GLOW = 1.5, FX_ORBIT = 10, FX_RISE = 20, FX_ARC = 30;

export type HeldKind = ItemId | 'mg' | 'die';

/** [width, height, depth, x, y, z, color, fx] in gun space (forward is +Z) */
export type FxPart = [number, number, number, number, number, number, string, number];

interface Kind { code: number; center: [number, number, number]; parts: FxPart[] }

/** small cubes on a circle around `c` (in the XY plane, or XZ for the die) */
function ring(n: number, radius: number, size: number, c: [number, number, number], colors: string[], fx: number, flat = false): FxPart[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2, x = Math.cos(a) * radius, y = Math.sin(a) * radius;
    const z = (i % 3 - 1) * radius * 0.35;
    return [size, size, size, c[0] + x, c[1] + (flat ? z : y), c[2] + (flat ? y : z), colors[i % colors.length], fx];
  });
}

/** a jagged lightning line between the magnet poles, in small segments */
function arcs(): FxPart[] {
  const out: FxPart[] = [];
  for (const [y, z] of [[0.02, 0.405], [0.035, 0.385], [0.005, 0.425]]) {
    for (let x = -0.048; x <= 0.049; x += 0.012) out.push([0.015, 0.0055, 0.0055, x, y, z, '#bff6ff', FX_ARC]);
  }
  return out;
}

const KINDS: Partial<Record<HeldKind, Kind>> = {
  mg: { code: 1, center: [0, 0.03, 0.55], parts: [] },
  shotgun: { code: 1, center: [0, 0.03, 0.4], parts: [] },
  rifle: { code: 1, center: [0, 0.03, 0.6], parts: [] },
  magnet: { code: 2, center: [0, 0.02, 0.4], parts: arcs() },
  swapper: { code: 3, center: [0, 0.03, 0.41], parts: ring(ultra ? 9 : 6, 0.075, 0.013, [0, 0.03, 0.41], ['#c47dff', '#7fe9ff'], FX_ORBIT) },
  thief: { code: 4, center: [0, 0.02, 0.45], parts: ring(ultra ? 6 : 4, 0.085, 0.009, [0, 0.02, 0.45], ['#b98aff', '#8a5bd6'], FX_ORBIT) },
  meteor: {
    code: 5, center: [0, 0.03, 0.36],
    parts: ring(ultra ? 14 : 9, 0.032, 0.009, [0, 0.03, 0.35], ['#ffb02e', '#ff5a1a', '#ffe27a'], FX_RISE, true),
  },
  grenade: { code: 6, center: [0, 0.02, 0.12], parts: [[0.022, 0.022, 0.012, 0, 0.02, 0.062, '#ff2d2d', FX_GLOW]] },
  boomerang: { code: 7, center: [0, 0, 0.15], parts: [] },
  die: { code: 8, center: [0, 0, 0], parts: ring(ultra ? 14 : 9, 0.47, 0.022, [0, 0, 0], ['#fff2a8', '#bfe6ff', '#ffd34d'], FX_ORBIT, true) },
};

export function fxParts(kind: HeldKind): FxPart[] {
  return KINDS[kind]?.parts ?? [];
}

const WGSL_FRAG = `
#ifdef GFX_HELD
{
  let kind : i32 = i32(uniforms.gfxHeld.x);
  let heat : f32 = uniforms.gfxHeld.y;
  let t : f32 = uniforms.gfxHeld.z;
  let p : vec3f = fragmentInputs.vGfxPos;
  let tag : f32 = fragmentInputs.vColor.a;
  let part : vec3f = fragmentInputs.vColor.rgb;
  let fres : f32 = pow(1.0 - clamp(dot(normalW, viewDirectionW), 0.0, 1.0), 3.0);
  let hi : f32 = max(part.r, max(part.g, part.b));
  let sat : f32 = (hi - min(part.r, min(part.g, part.b))) / max(hi, 0.001);
  let metal : f32 = 1.0 - smoothstep(0.18, 0.45, sat);
  var add : vec3f = vec3f(0.0);
  if (tag > 1.2) {
    // glowing bits (sparks, shards, embers, lights)
    var pulse : f32 = 0.85 + 0.35 * sin(t * 9.0 + p.x * 90.0 + p.y * 70.0);
    if (kind == 6) { pulse = 0.15 + 1.6 * step(0.55, fract(t * 1.4)); }
    color = vec4f(part * 2.1 * pulse, color.a);
  } else if (kind == 1) {
    let h : f32 = heat * smoothstep(0.08, 0.5, p.z) * metal;
    add = vec3f(1.0, 0.24, 0.03) * h * h * 1.9 + vec3f(1.0, 0.75, 0.35) * pow(h, 5.0) * 1.3;
    add += vec3f(0.55, 0.7, 0.9) * (1.0 - smoothstep(0.0, 0.035, abs(fract(t * 0.16) * 2.6 - 0.8 - p.z - p.y * 0.8))) * 0.22 * metal;
    // brushed steel: fine streaks along the gun + a soft reflection line on the sides
    let streak : f32 = gfxNoise(vec3f(p.x * 230.0, p.y * 230.0, p.z * 16.0)) - 0.5;
    color = vec4f(color.rgb * (1.0 + streak * 0.22 * metal), color.a);
    add += vec3f(0.6, 0.72, 0.9) * exp(-abs(fract(p.y * 9.0 + 0.35 + p.z * 0.35) - 0.5) * 26.0) * (0.05 + 0.05 * fres) * metal;
    // scope lens: coated glass
    if (part.b > 0.85 && part.r < 0.75) { add += (0.5 + 0.5 * cos(vec3f(0.0, 2.1, 4.2) + fres * 7.0 + t * 0.6)) * (0.25 + fres); }
  } else if (kind == 2) {
    let flick : f32 = 0.5 + 0.5 * gfxNoise(vec3f(t * 14.0, p.x * 40.0, p.z * 30.0));
    if (part.r > part.b * 1.8) { add = vec3f(0.25, 0.8, 1.0) * pow(max(sin(p.z * 70.0 - t * 11.0), 0.0), 10.0) * 0.9; }
    else if (p.z > 0.33) { add = vec3f(0.2, 0.75, 1.0) * flick * 0.9; }
  } else if (kind == 3) {
    let n : f32 = gfxNoise(p * 30.0 + vec3f(sin(t + p.z * 9.0), cos(t * 1.3), t * 1.6));
    if (part.b > 0.8 && sat > 0.4) { color = vec4f(mix(vec3f(0.45, 0.12, 0.95), vec3f(0.25, 0.95, 1.0), smoothstep(0.3, 0.75, n)) * (1.1 + n), color.a); }
    else { add = vec3f(0.62, 0.3, 1.0) * (1.0 - smoothstep(0.0, 0.045, abs(n - 0.5))) * 0.85 + vec3f(0.4, 0.8, 1.0) * fres * 0.45; }
  } else if (kind == 4) {
    let wave : f32 = pow(max(sin(p.z * 26.0 - t * 4.5 + p.y * 34.0), 0.0), 8.0);
    add = vec3f(0.65, 0.3, 1.0) * (wave * 0.7 + fres * 0.55);
  } else if (kind == 5) {
    if (part.r > 0.85) {
      let n : f32 = gfxNoise(vec3f(p.x * 46.0, p.y * 46.0 - t * 5.5, p.z * 46.0));
      color = vec4f(mix(vec3f(0.85, 0.1, 0.0), vec3f(1.0, 0.9, 0.3), smoothstep(0.25, 0.8, n)) * (1.1 + n * 1.3), color.a);
    } else {
      let crack : f32 = 1.0 - smoothstep(0.0, 0.05, abs(gfxNoise(p * 34.0) - 0.5));
      add = vec3f(1.0, 0.35, 0.05) * crack * smoothstep(0.05, 0.3, p.z) * (0.7 + 0.3 * sin(t * 5.0 - p.z * 30.0));
    }
  } else if (kind == 6 || kind == 7) {
    let sweep : f32 = 1.0 - smoothstep(0.0, 0.05, abs(fract(t * 0.22) * 2.4 - 0.9 - p.z * 1.6 - p.x));
    add = vec3f(1.0, 0.9, 0.55) * (sweep * 0.3 + fres * 0.3);
  } else if (kind == 8) {
    let iris : vec3f = 0.5 + 0.5 * cos(vec3f(0.0, 2.1, 4.2) + fres * 5.0 + p.y * 9.0 + p.x * 7.0 + t * 1.4);
    color = vec4f(color.rgb * mix(vec3f(1.0), iris * 1.5, 0.13 + fres * 0.3), color.a);
    add = iris * (0.02 + fres * 0.4);
  }
  color = vec4f(color.rgb + add, color.a);
}
#endif`;

/** the same in GLSL: typed `let x : T =` declarations become `T x =` */
const GLSL_FRAG = WGSL_FRAG
  .replace(/\b(?:let|var) (\w+) : (f32|i32|vec3f) =/g, (_, name: string, type: string) => `${{ f32: 'float', i32: 'int', vec3f: 'vec3' }[type]} ${name} =`)
  .replace(/\bi32\(/g, 'int(')
  .replace(/uniforms\.|fragmentInputs\./g, '')
  .replace(/color = vec4f\((.*), color\.a\);/g, 'color = vec4($1, color.a);')
  .replace(/vec3f/g, 'vec3');

const WGSL_VERT = `
#ifdef GFX_HELD
{
  let tag = colorUpdated.a;
  let t = uniforms.gfxHeld.z;
  if (tag > 5.0) {
    let c = uniforms.gfxCenter;
    let q = positionUpdated - c;
    if (tag > 25.0) {
      // lightning: each segment jumps around, whole lines flicker out
      let line = floor(q.z * 50.0 + 3.0);
      let jump = fract(sin(floor(t * 17.0) * 12.9898 + floor(q.x * 83.0) * 78.233 + line * 37.7) * 43758.5453) - 0.5;
      let on = step(0.3, fract(sin(floor(t * 9.0) * 91.7 + line * 17.3) * 43758.5453));
      positionUpdated = vec3f(positionUpdated.x, positionUpdated.y + jump * 0.034 * (1.0 - abs(q.x) * 14.0), positionUpdated.z + jump * 0.012);
      positionUpdated = mix(vec3f(0.0, c.y - 0.01, c.z - 0.05), positionUpdated, on);
    } else if (tag > 15.0) {
      // embers rising from the tip
      let phase = fract(atan2(q.z, q.x) / 6.2831853);
      let age = fract(t * 0.9 + phase * 3.7);
      positionUpdated = positionUpdated + vec3f(sin(t * 5.0 + phase * 20.0) * 0.022 * age, age * 0.14, -age * 0.02);
    } else {
      // orbit: around the barrel axis (the die: around the up axis)
      let die = uniforms.gfxHeld.x > 7.5;
      let a = t * select(2.6, 1.3, die);
      let s = sin(a);
      let k = cos(a);
      if (die) { positionUpdated = c + vec3f(q.x * k - q.z * s, q.y + sin(t * 3.0 + q.x * 9.0) * 0.06, q.x * s + q.z * k); }
      else { positionUpdated = c + vec3f(q.x * k - q.y * s, q.x * s + q.y * k, q.z + sin(t * 4.0 + q.x * 60.0) * 0.012); }
    }
  }
}
#endif`;

const GLSL_VERT = `
#ifdef GFX_HELD
{
  float tag = colorUpdated.a;
  float t = gfxHeld.z;
  if (tag > 5.0) {
    vec3 c = gfxCenter;
    vec3 q = positionUpdated - c;
    if (tag > 25.0) {
      float line = floor(q.z * 50.0 + 3.0);
      float jump = fract(sin(floor(t * 17.0) * 12.9898 + floor(q.x * 83.0) * 78.233 + line * 37.7) * 43758.5453) - 0.5;
      float on = step(0.3, fract(sin(floor(t * 9.0) * 91.7 + line * 17.3) * 43758.5453));
      positionUpdated = vec3(positionUpdated.x, positionUpdated.y + jump * 0.034 * (1.0 - abs(q.x) * 14.0), positionUpdated.z + jump * 0.012);
      positionUpdated = mix(vec3(0.0, c.y - 0.01, c.z - 0.05), positionUpdated, on);
    } else if (tag > 15.0) {
      float phase = fract(atan(q.z, q.x) / 6.2831853);
      float age = fract(t * 0.9 + phase * 3.7);
      positionUpdated += vec3(sin(t * 5.0 + phase * 20.0) * 0.022 * age, age * 0.14, -age * 0.02);
    } else {
      bool die = gfxHeld.x > 7.5;
      float a = t * (die ? 1.3 : 2.6);
      float s = sin(a), k = cos(a);
      if (die) positionUpdated = c + vec3(q.x * k - q.z * s, q.y + sin(t * 3.0 + q.x * 9.0) * 0.06, q.x * s + q.z * k);
      else positionUpdated = c + vec3(q.x * k - q.y * s, q.x * s + q.y * k, q.z + sin(t * 4.0 + q.x * 60.0) * 0.012);
    }
  }
}
#endif`;

class HeldPlugin extends MaterialPluginBase {
  private kind: number;
  private center: Vector3;
  private heat = 0;
  private heatedAt = 0;

  constructor(material: Material, kind: Kind) {
    super(material, 'GfxHeld', 220, { GFX_HELD: false });
    this.kind = kind.code;
    this.center = new Vector3(...kind.center);
    this._enable(true);
  }

  getClassName() { return 'GfxHeldPlugin'; }
  isCompatible() { return true; }
  prepareDefines(defines: Record<string, unknown>) { defines['GFX_HELD'] = true; }
  getUniforms() { return { ubo: [{ name: 'gfxHeld', size: 4, type: 'vec4' }, { name: 'gfxCenter', size: 3, type: 'vec3' }] }; }

  /** barrel heat 0..1, cooling down */
  private current() { return this.heat * Math.exp(-(gfxEnv.time - this.heatedAt) / 2.2); }

  warm(amount: number) {
    this.heat = Math.min(1, this.current() + amount);
    this.heatedAt = gfxEnv.time;
  }

  bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh) {
    ubo.updateFloat4('gfxHeld', this.kind, this.current(), gfxEnv.time, 0);
    ubo.updateVector3('gfxCenter', this.center);
  }

  getCustomCode(type: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> {
    const wgsl = language === ShaderLanguage.WGSL;
    return type === 'vertex'
      ? { CUSTOM_VERTEX_UPDATE_POSITION: wgsl ? WGSL_VERT : GLSL_VERT }
      : { CUSTOM_FRAGMENT_BEFORE_FOG: wgsl ? WGSL_FRAG : GLSL_FRAG };
  }
}

/** give a held item's material its effects (needs the surface shading plugin of fancy levels) */
export function applyHeldEffects(material: Material, kind: HeldKind) {
  const k = KINDS[kind];
  if (k) new HeldPlugin(material, k);
}

/** a shot was fired with this model: the barrel heats up */
export function warmHeld(mesh: AbstractMesh | null | undefined, amount: number) {
  (mesh?.material?.pluginManager?.getPlugin('GfxHeld') as HeldPlugin | null)?.warm(amount);
}
