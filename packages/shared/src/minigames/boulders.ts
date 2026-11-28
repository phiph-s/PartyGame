import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Kugelhagel: a square platform, cannons slide along rails on all four sides and fire boulders
 * straight across. Every shot is announced by a glowing lane on the floor. Small boulders can be
 * jumped, big ones must be dodged. The barrage ramps up hard over the round: more boulders per
 * wave, shorter breaks, faster shots and mixed patterns (crossfire, walls with gaps, lanes aimed
 * at players, wobbling and bouncing boulders). Every wave leaves at least one free spot.
 * Getting hit flings you off. Last one standing wins.
 *
 * Boulder motion is deterministic from its spawn parameters (server hit checks and client
 * rendering use `boulderAt`).
 */

export const BOULDERS = {
  /** half size of the platform */
  half: 10,
  floorY: ARENA_ORIGIN.y + 0.4,
  /** cannon muzzle distance from the center (along the shot direction) */
  muzzle: 12.2,
  /** warning time before a shot (at the start; shrinks to `warnLate` at full intensity) */
  warn: 1.15,
  warnLate: 0.8,
  /** seconds of play until full intensity */
  ramp: 42,
  bigR: 1.25,
  smallR: 0.48,
  /** gravity for boulders rolling off the far edge */
  fallG: 26,
} as const;

/** spawn parameters of one shot (sent as-is to the clients) */
export interface BoulderShot {
  /** id */
  i: number;
  /** fire time (play time) */
  t: number;
  /** side: 0 = from -x towards +x, 1 = from +x, 2 = from -z towards +z, 3 = from +z */
  s: number;
  /** lateral offset of the lane from the center line (m) */
  o: number;
  /** radius */
  r: number;
  /** speed (m/s) */
  v: number;
  /** sideways wobble amplitude (m), 0 = straight */
  a: number;
  /** wobble angular frequency (rad/s) */
  f: number;
  /** bounce height (m), absent = rolls */
  h?: number;
  /** bounce angular frequency (rad/s): height = h·|sin(bf·u)| */
  bf?: number;
}

/** roll direction (x, z) of a side */
export function sideDir(s: number): { x: number; z: number } {
  return s === 0 ? { x: 1, z: 0 } : s === 1 ? { x: -1, z: 0 } : s === 2 ? { x: 0, z: 1 } : { x: 0, z: -1 };
}

/** scratch result of `boulderAt` (reused, no allocation) */
export interface BoulderPose {
  x: number; y: number; z: number;
  /** distance travelled along the roll direction, measured from the center (−muzzle at fire time) */
  along: number;
  /** current lateral offset */
  lat: number;
  /** true while the boulder is on the platform (hits count) */
  live: boolean;
}

/** pose of a shot at play time `t` (before the fire time it sits in the muzzle) */
export function boulderAt(b: BoulderShot, t: number, out: BoulderPose): BoulderPose {
  const H = BOULDERS.half;
  const u = Math.max(0, t - b.t);
  const along = -BOULDERS.muzzle + b.v * u;
  const lat = b.o + (b.a ? b.a * Math.sin(b.f * u) : 0);
  const d = sideDir(b.s);
  // lateral axis = d rotated by +90° around y
  const lx = -d.z, lz = d.x;
  out.x = ARENA_ORIGIN.x + d.x * along + lx * lat;
  out.z = ARENA_ORIGIN.z + d.z * along + lz * lat;
  let y = BOULDERS.floorY + b.r + (b.h ? b.h * Math.abs(Math.sin((b.bf ?? 0) * u)) : 0);
  // past the far edge: falls into the void
  const edge = H + b.r * 0.6;
  if (along > edge) {
    const tf = (along - edge) / b.v;
    y -= 0.5 * BOULDERS.fallG * tf * tf;
  }
  out.y = y;
  out.along = along;
  out.lat = lat;
  out.live = along > -H - b.r && along < edge && Math.abs(lat) < H + b.r;
  return out;
}

/** time when a shot is gone for good (fell far below) */
export function boulderEnd(b: BoulderShot): number {
  return b.t + (BOULDERS.muzzle + BOULDERS.half + b.r) / b.v + 1.4;
}

export const boulders: MinigameDef = {
  info: {
    id: 'boulders',
    name: 'Kugelhagel',
    icon: '🪨',
    description: 'Kanonen feuern immer mehr Felsbrocken über die Plattform – leuchtende Bahnen warnen vorher. Kleine überspringen, großen ausweichen, Lücken finden! Wer zuletzt steht, gewinnt.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const H = BOULDERS.half, fy = BOULDERS.floorY;
    const objects: ArenaObject[] = [];
    // 0: platform
    objects.push({ kind: 'box', x: ox, y: oy, z: oz, hx: H, hy: 0.4, hz: H, color: '#e9e2d4', tag: 'floor' });
    objects.push({ kind: 'box', x: ox, y: oy - 1.1, z: oz, hx: H - 0.8, hy: 0.7, hz: H - 0.8, color: '#a89f8f', collide: false });
    objects.push({ kind: 'box', x: ox, y: oy - 2.2, z: oz, hx: H - 2.4, hy: 0.5, hz: H - 2.4, color: '#8f8676', collide: false });
    // checker tiles on top (deco)
    const tiles = 5, ts = (H * 2) / tiles;
    const tcols = ['#f4efe6', '#dcefff', '#f4efe6', '#fff0c9'];
    for (let gz = 0; gz < tiles; gz++) for (let gx = 0; gx < tiles; gx++) {
      if ((gx + gz) % 2) continue;
      objects.push({
        kind: 'box', x: ox - H + (gx + 0.5) * ts, y: fy + 0.008, z: oz - H + (gz + 0.5) * ts,
        hx: ts / 2 - 0.05, hy: 0.008, hz: ts / 2 - 0.05, color: tcols[(gx + gz * 3) % tcols.length], collide: false,
      });
    }
    // edge trim (deco, flush with the floor)
    const trim = ['#ff9f80', '#7fd1ff', '#9be27a', '#ffd36e'];
    objects.push({ kind: 'box', x: ox, y: fy - 0.1, z: oz - H, hx: H, hy: 0.12, hz: 0.12, color: trim[0], collide: false });
    objects.push({ kind: 'box', x: ox, y: fy - 0.1, z: oz + H, hx: H, hy: 0.12, hz: 0.12, color: trim[1], collide: false });
    objects.push({ kind: 'box', x: ox - H, y: fy - 0.1, z: oz, hx: 0.12, hy: 0.12, hz: H, color: trim[2], collide: false });
    objects.push({ kind: 'box', x: ox + H, y: fy - 0.1, z: oz, hx: 0.12, hy: 0.12, hz: H, color: trim[3], collide: false });
    // cannon rails on all four sides (lower than the floor, not walkable: deco only)
    const rd = BOULDERS.muzzle + 0.8;
    const railCol = '#8a7fd8';
    objects.push({ kind: 'box', x: ox, y: fy - 0.6, z: oz - rd, hx: H + 1, hy: 0.25, hz: 0.9, color: railCol, collide: false, tag: 'rail' });
    objects.push({ kind: 'box', x: ox, y: fy - 0.6, z: oz + rd, hx: H + 1, hy: 0.25, hz: 0.9, color: railCol, collide: false, tag: 'rail' });
    objects.push({ kind: 'box', x: ox - rd, y: fy - 0.6, z: oz, hx: 0.9, hy: 0.25, hz: H + 1, color: railCol, collide: false, tag: 'rail' });
    objects.push({ kind: 'box', x: ox + rd, y: fy - 0.6, z: oz, hx: 0.9, hy: 0.25, hz: H + 1, color: railCol, collide: false, tag: 'rail' });
    // corner towers
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = ox + sx * rd, z = oz + sz * rd;
      objects.push({ kind: 'cyl', x, y: fy - 0.5, z, hx: 1.3, hy: 2.2, hz: 0, tess: 6, color: '#c9c2b4', collide: false });
      objects.push({ kind: 'cyl', x, y: fy + 1.9, z, hx: 1.6, hy: 0.3, hz: 0, tess: 6, color: '#ff9f80', collide: false });
      objects.push({ kind: 'cyl', x, y: fy + 2.7, z, hx: 0.5, hy: 0.5, hz: 0, tess: 6, color: '#ffd36e', collide: false, tag: 'lamp' });
    }
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 7, z: oz - rd - 5, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 4.8, y: fy + 1.0, z: oz + Math.sin(a) * 4.8 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 8.5, z: oz - rd - 5 }, killY: oy - 10 };
  },
};
