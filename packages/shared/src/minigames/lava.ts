import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Lava steigt: a climbing tower. A wide base platform around a rock column, two mirrored spiral
 * stairways of floating hex ledges (generated from the seed, identical for both sides = fair),
 * a few big "safe" islands on the way and a crumbly summit at ~30 m. Lava rises from below,
 * faster and faster. Most ledges crack shortly after being stepped on and come back a few seconds
 * later (as long as the lava hasn't swallowed them).
 *
 * All heights below are relative to ARENA_ORIGIN.y (base platform top = 0).
 * Jump budget: vertical steps 0.6–1.0 m, edge gaps ≤ ~1.8 m (≤ 3 m incl. corners), see README tips.
 */

export const LAVA = {
  /** lava surface at t = 0 (relative) */
  start: -4,
  /** m/s at the start */
  v0: 0.3,
  /** acceleration (m/s²): height = start + v0·t + acc·t² */
  acc: 0.0055,
  /** summit top height */
  summit: 30,
  /** the lava never rises above this (summit stays dry, survivors tie at the end) */
  cap: 28.6,
  /** seconds a cracking ledge holds after the first touch */
  crackDelay: 1.8,
  /** summit tiles hold a bit longer */
  summitDelay: 2.4,
  /** seconds until a cracked ledge comes back */
  respawn: 4.0,
  /** summit tiles come back faster */
  summitRespawn: 3.5,
  /** spiral radius range */
  rMin: 7.3,
  rMax: 8.0,
  columnR: 3,
  columnTop: 22,
  baseR: 10,
} as const;

/** lava surface height relative to ARENA_ORIGIN.y at play time t */
export function lavaHeight(t: number): number {
  const tt = Math.max(0, t);
  return Math.min(LAVA.cap, LAVA.start + LAVA.v0 * tt + LAVA.acc * tt * tt);
}

/** rising speed (m/s) at play time t */
export function lavaSpeed(t: number): number {
  const tt = Math.max(0, t);
  return lavaHeight(tt) >= LAVA.cap ? 0 : LAVA.v0 + 2 * LAVA.acc * tt;
}

interface Step { ang: number; R: number; top: number; r: number; kind: 'pillar' | 'crack' | 'safe' }

const BAND = ['#9be27a', '#7fd1ff', '#c7a4ff', '#ffd36e', '#ff9f80'];
const IN = Math.cos(Math.PI / 6); // inradius / circumradius of a hexagon

/** the spiral (one side; the other side is the same rotated by π) */
function spiral(rnd: () => number): Step[] {
  const steps: Step[] = [];
  let ang = rnd() * Math.PI * 2, R = (LAVA.rMin + LAVA.rMax) / 2, top = 0.9, r = 1.8;
  steps.push({ ang, R, top, r, kind: 'pillar' });
  let n = 0;
  while (top < LAVA.summit - 1.0) {
    n++;
    const rise = 0.7 + rnd() * 0.3;
    const kind: Step['kind'] = n % 11 === 0 && top + rise < LAVA.summit - 5 ? 'safe' : n < 2 ? 'pillar' : 'crack';
    const nr = kind === 'safe' ? 2.4 : 1.7 + rnd() * 0.2;
    const gap = 0.9 + rnd() * 0.8;
    const d = Math.max(r * IN + nr * IN + gap, r + nr + 0.3);
    const last = top + rise >= LAVA.summit - 1.0;
    const nR = last ? LAVA.rMin : Math.max(LAVA.rMin, Math.min(LAVA.rMax, R + (rnd() - 0.5) * 0.7));
    const avg = (R + nR) / 2;
    ang += 2 * Math.asin(Math.min(0.99, d / (2 * avg)));
    R = nR; r = nr; top += rise;
    steps.push({ ang, R, top, r, kind });
  }
  return steps;
}

export const lava: MinigameDef = {
  info: {
    id: 'lava',
    name: 'Lava steigt',
    icon: '🌋',
    description: 'Die Lava steigt immer schneller! Kletter den Turm hinauf – die meisten Felsen bröckeln, wenn du draufstehst. Wer zuletzt übrig ist, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    const deco = (o: Omit<ArenaObject, 'collide'>) => objects.push({ ...o, x: ox + o.x, y: oy + o.y, z: oz + o.z, collide: false });

    // --- base platform (octagon) + rim ---
    objects.push({ kind: 'cyl', x: ox, y: oy - 0.5, z: oz, hx: LAVA.baseR, hy: 0.5, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4', tag: 'base' });
    deco({ kind: 'cyl', x: 0, y: -1.6, z: 0, hx: LAVA.baseR * 0.85, hy: 0.7, hz: 0, tess: 8, yaw: 0.2, color: '#8a8478' });
    deco({ kind: 'cyl', x: 0, y: -2.8, z: 0, hx: LAVA.baseR * 0.6, hy: 0.6, hz: 0, tess: 8, yaw: 0.6, color: '#6e675e' });

    // --- rock column in the middle (stacked hex drums, slightly twisted) ---
    const drums = 6;
    for (let k = 0; k < drums; k++) {
      const h = LAVA.columnTop / drums;
      const rr = LAVA.columnR * (1 - k * 0.04);
      objects.push({
        kind: 'cyl', x: ox, y: oy + h * (k + 0.5), z: oz, hx: rr, hy: h / 2, hz: 0, tess: 6, yaw: k * 0.35,
        color: k % 2 ? '#a39a8c' : '#b8ae9e', tag: 'column',
      });
    }

    // --- two mirrored spirals ---
    const steps = spiral(rnd);
    let sideIdx = 0;
    for (const side of [0, Math.PI]) {
      steps.forEach((s, k) => {
        const a = s.ang + side;
        const x = ox + Math.cos(a) * s.R, z = oz + Math.sin(a) * s.R;
        const yaw = rnd() * Math.PI;
        if (s.kind === 'pillar') {
          // low steps stand on the base platform
          objects.push({ kind: 'cyl', x, y: oy + s.top / 2, z, hx: s.r, hy: s.top / 2, hz: 0, tess: 6, yaw, color: '#e9e4d8', tag: 'step' });
          return;
        }
        const hy = s.kind === 'safe' ? 0.45 : 0.32;
        const color = s.kind === 'safe' ? '#f4f1ea' : BAND[Math.min(BAND.length - 1, Math.floor(s.top / (LAVA.summit / BAND.length)))];
        objects.push({ kind: 'cyl', x, y: oy + s.top - hy, z, hx: s.r, hy, hz: 0, tess: 6, yaw, color, tag: s.kind === 'safe' ? 'safe' : `crack:${sideIdx}:${k}` });
        // small rock "root" hanging below each ledge (look)
        deco({ kind: 'cyl', x: x - ox, y: s.top - hy * 2 - 0.35, z: z - oz, hx: s.r * 0.6, hy: 0.35, hz: 0, tess: 6, yaw: yaw + 0.5, color: '#8a8478' });
        if (s.kind === 'safe') {
          // flag on the safe island
          deco({ kind: 'cyl', x: x - ox, y: s.top + 1.3, z: z - oz, hx: 0.07, hy: 1.3, hz: 0, tess: 6, color: '#f4f1ea' });
          deco({ kind: 'box', x: x - ox + 0.45, y: s.top + 2.25, z: z - oz, hx: 0.42, hy: 0.28, hz: 0.03, color: '#9be27a', yaw: 0 });
        }
      });
      sideIdx++;
    }

    // --- summit: center tile + ring of 6, aligned so a ring tile faces each spiral end ---
    const endAng = steps[steps.length - 1].ang;
    const st = LAVA.summit;
    objects.push({ kind: 'cyl', x: ox, y: oy + st - 0.3, z: oz, hx: 1.9, hy: 0.3, hz: 0, tess: 6, yaw: -endAng, color: '#ffe9a8', tag: 'summit' });
    for (let k = 0; k < 6; k++) {
      const a = endAng + (k / 6) * Math.PI * 2;
      objects.push({
        kind: 'cyl', x: ox + Math.cos(a) * 3.4, y: oy + st - 0.3, z: oz + Math.sin(a) * 3.4, hx: 1.85, hy: 0.3, hz: 0, tess: 6,
        yaw: -a + Math.PI / 6, color: k % 2 ? '#ffd36e' : '#ffb347', tag: 'summit',
      });
    }
    // crown on top of the column (deco under the summit)
    deco({ kind: 'cyl', x: 0, y: st - 1.0, z: 0, hx: 1.2, hy: 0.4, hz: 0, tess: 6, color: '#8a8478' });

    // --- spectator balcony, high above the lava ---
    const spec = { x: 0, y: 36, z: -24 };
    objects.push({ kind: 'box', x: ox + spec.x, y: oy + spec.y, z: oz + spec.z, hx: 6, hy: 0.35, hz: 2.5, color: '#c9c2b4', tag: 'spectator' });
    deco({ kind: 'box', x: spec.x, y: spec.y + 0.7, z: spec.z + 2.4, hx: 6, hy: 0.35, hz: 0.1, color: '#ff9f80' });

    // --- floating rocks far away (look) ---
    for (let i = 0; i < 16; i++) {
      const a = rnd() * Math.PI * 2, d = 22 + rnd() * 22, y = -3 + rnd() * 30;
      const r = 0.8 + rnd() * 2;
      deco({ kind: 'cyl', x: Math.cos(a) * d, y, z: Math.sin(a) * d, hx: r, hy: r * 0.6, hz: 0, tess: 5 + Math.floor(rnd() * 3), yaw: rnd() * 3, color: rnd() < 0.5 ? '#6e675e' : '#8a8478' });
    }

    // spawns on both sides of the axis between the two spiral starts: same distance to either start
    const a0 = steps[0].ang;
    const ax = Math.cos(a0), az = Math.sin(a0), nx = -az, nz = ax;
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? -1 : 1, along = [-0.9, 0.9, -2.7, 2.7][i >> 1];
      spawns.push({ x: ox + nx * side * 5.4 + ax * along, y: oy + 1.2, z: oz + nz * side * 5.4 + az * along });
    }
    return {
      objects,
      spawns,
      spectator: { x: ox + spec.x, y: oy + spec.y + 1.3, z: oz + spec.z },
      spawnYaw: Math.atan2(ax, az),
      killY: oy - 10,
    };
  },
};
