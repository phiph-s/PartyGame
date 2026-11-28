import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Balken-Karussell: a round platform with a central pillar. A long bar sweeps around at ankle
 * height (jump over it!). Later a second bar joins at head height, rotating the other way
 * (stay on the ground when it passes!). Both speed up. Getting hit flings you off the platform.
 * Last one standing wins.
 */

export const SWEEP = {
  radius: 9,
  /** top of the platform floor */
  floorY: ARENA_ORIGIN.y + 0.4,
  pillarR: 1.1,
  /** low bar: full diameter, center height above the floor, half thickness */
  lowLen: 9.8,
  lowY: 0.32,
  lowH: 0.2,
  /** high bar: one arm from `highIn` to `highOut`, bottom edge above floor (standing head = 1.8) */
  highIn: 1.2,
  highOut: 9.8,
  highBottom: 1.95,
  highH: 0.22,
  /** half thickness of both bars in the sweep direction */
  barW: 0.22,
  /** the high bar appears at this play time (descends during the 3 s before) */
  highAt: 15,
  /** index of the objects (see buildArena) */
  iLow: 0,
  iHigh: 1,
  iHub: 2,
} as const;

/** angle of the low bar (rad) at play time t: gentle start, then speeding up */
export function lowAngle(t: number): number {
  const w0 = 0.95, acc = 0.018, ramp = 3;
  // starts just past a spawn direction, so everybody gets >= 2 s before the first pass
  const off = -0.2356;
  if (t <= 0) return off;
  if (t < ramp) return off + (w0 * t * t) / (2 * ramp); // ramp 0 -> w0
  return off + (w0 * ramp) / 2 + w0 * (t - ramp) + acc * 0.5 * (t * t - ramp * ramp);
}
export function lowSpeed(t: number): number {
  return t < 3 ? (0.95 * Math.max(0, t)) / 3 : 0.95 + 0.018 * t;
}
/** angle of the high bar, rotating the other way */
export function highAngle(t: number): number {
  const u = Math.max(0, t - SWEEP.highAt);
  return Math.PI * 0.75 - (0.8 * u + 0.5 * 0.014 * u * u);
}
export function highSpeed(t: number): number {
  return -(0.8 + 0.014 * Math.max(0, t - SWEEP.highAt));
}
/** y of the high bar center (drops in from above before it becomes active) */
export function highCenterY(t: number): number {
  const base = SWEEP.floorY + SWEEP.highBottom + SWEEP.highH;
  const k = Math.min(1, Math.max(0, (SWEEP.highAt - t) / 3));
  return base + k * k * 12;
}
/** unit direction (x,z) of a bar with rotation `yaw` (local +x axis after a Y rotation) */
export function barDir(yaw: number): { x: number; z: number } {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

export const sweeper: MinigameDef = {
  info: {
    id: 'sweeper',
    name: 'Balken-Karussell',
    icon: '🌀',
    description: 'Spring über den gelben Balken, bleib unten, wenn der rote kommt! Wer getroffen wird, fliegt. Wer zuletzt steht, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const fy = SWEEP.floorY;
    const objects: ArenaObject[] = [];
    // 0: low bar (yellow), 1: high bar (red), 2: spinning hub on the pillar — all deco, hits are server-side
    objects.push({ kind: 'box', x: ox, y: fy + SWEEP.lowY, z: oz, hx: SWEEP.lowLen, hy: SWEEP.lowH, hz: SWEEP.barW, color: '#ffd23f', collide: false, kinematic: true, tag: 'low' });
    const hl = (SWEEP.highOut - SWEEP.highIn) / 2;
    objects.push({ kind: 'box', x: ox, y: highCenterY(-10), z: oz, hx: hl, hy: SWEEP.highH, hz: SWEEP.barW, color: '#ff4d5e', collide: false, kinematic: true, tag: 'high' });
    objects.push({ kind: 'cyl', x: ox, y: fy + 3.3, z: oz, hx: 1.5, hy: 0.25, hz: 0, tess: 8, color: '#ff9f80', collide: false, kinematic: true, tag: 'hub' });
    // platform + rings (rings are thin deco disks on top)
    objects.push({ kind: 'cyl', x: ox, y: oy, z: oz, hx: SWEEP.radius, hy: 0.4, hz: 0, tess: 20, color: '#c9c2b4', tag: 'floor' });
    objects.push({ kind: 'cyl', x: ox, y: oy - 0.9, z: oz, hx: SWEEP.radius - 0.6, hy: 0.6, hz: 0, tess: 20, color: '#a89f8f', collide: false });
    const rings = ['#ff9f80', '#f4efe6', '#7fd1ff', '#f4efe6', '#9be27a', '#e9e2d4'];
    const radii = [8.9, 8.4, 6.6, 6.2, 3.8, 3.4];
    radii.forEach((r, i) => objects.push({ kind: 'cyl', x: ox, y: fy + 0.012 * (i + 1), z: oz, hx: r, hy: 0.012, hz: 0, tess: 20, color: rings[i], collide: false }));
    // central pillar (solid, too tall to stand on)
    objects.push({ kind: 'cyl', x: ox, y: fy + 1.6, z: oz, hx: SWEEP.pillarR, hy: 1.6, hz: 0, tess: 8, color: '#8a7fd8' });
    objects.push({ kind: 'cyl', x: ox, y: fy + 3.75, z: oz, hx: 0.5, hy: 0.25, hz: 0, tess: 8, color: '#ffd36e', collide: false });
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - 16, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      // between the low bar's start directions (it starts along the x axis)
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 5.2, y: fy + 1.2, z: oz + Math.sin(a) * 5.2 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 16 }, killY: oy - 10 };
  },

  animate(_arena, t, set) {
    const { x: ox, z: oz } = ARENA_ORIGIN;
    const a = lowAngle(t);
    set(SWEEP.iLow, ox, SWEEP.floorY + SWEEP.lowY, oz, a);
    const h = highAngle(t), d = barDir(h), mid = (SWEEP.highIn + SWEEP.highOut) / 2;
    set(SWEEP.iHigh, ox + d.x * mid, highCenterY(t), oz + d.z * mid, h);
    set(SWEEP.iHub, ox, SWEEP.floorY + 3.3, oz, a);
  },
};
