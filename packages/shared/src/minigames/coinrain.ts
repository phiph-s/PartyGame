import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Münzregen: coins (and the odd bomb) rain down on a round arena. Grab as many coins as you can,
 * stay away from where the bombs land.
 */

export const COINRAIN = {
  arenaRadius: 11,
  /** height above the ground where objects appear */
  dropHeight: 16,
  /** seconds from appearing to landing */
  fallTime: 1.7,
  /** seconds a coin lies on the ground before it vanishes */
  lieTime: 3,
  /** horizontal pickup distance (capsule center to coin) */
  pickRadius: 1.0,
  bombRadius: 2.5,
  bombPenalty: 2,
  bigValue: 3,
} as const;

/** item kinds */
export const CR_COIN = 0, CR_BIG = 1, CR_BOMB = 2;

/** Height of an item at play time t (it falls with gravity-like easing, then rests at groundY). */
export function coinrainY(groundY: number, spawnT: number, t: number): number {
  const u = Math.min(1, Math.max(0, (t - spawnT) / COINRAIN.fallTime));
  return groundY + 0.35 + COINRAIN.dropHeight * (1 - u * u);
}

const FLOOR = ['#7fd1ff', '#9be27a', '#ffd36e'];
const PLAT = ['#ff9f80', '#b99cff', '#ffd36e', '#7fe0c8'];

export const coinrain: MinigameDef = {
  info: {
    id: 'coinrain',
    name: 'Münzregen',
    icon: '🪙',
    description: 'Münzen regnen vom Himmel – sammle so viele wie möglich! Große Goldmünzen zählen 3, Bomben kosten 2 Punkte.',
    controls: 'WASD laufen · Leertaste springen · Achte auf die Schatten am Boden',
    duration: 45,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const R = COINRAIN.arenaRadius;
    const objects: ArenaObject[] = [];
    // main floor (top at oy) + decorative rings slightly above (no collision)
    objects.push({ kind: 'cyl', x: ox, y: oy - 0.6, z: oz, hx: R, hy: 0.6, hz: 0, tess: 16, color: FLOOR[0], tag: 'floor' });
    objects.push({ kind: 'cyl', x: ox, y: oy - 1.6, z: oz, hx: R * 0.8, hy: 0.6, hz: 0, tess: 16, color: '#c9c2b4', collide: false });
    objects.push({ kind: 'cyl', x: ox, y: oy + 0.01, z: oz, hx: R * 0.78, hy: 0.01, hz: 0, tess: 16, color: FLOOR[1], collide: false });
    objects.push({ kind: 'cyl', x: ox, y: oy + 0.02, z: oz, hx: R * 0.45, hy: 0.01, hz: 0, tess: 16, color: FLOOR[2], collide: false });
    // little hex posts around the rim (they mark the edge but don't fence it in)
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + Math.PI / 16;
      objects.push({
        kind: 'cyl', x: ox + Math.cos(a) * (R - 0.35), y: oy + 0.3, z: oz + Math.sin(a) * (R - 0.35),
        hx: 0.25, hy: 0.3, hz: 0, tess: 6, color: i % 2 ? '#ffffff' : '#ff5a5f',
      });
    }
    // raised hex platforms: one in the middle, four between the spawns (positions vary with the seed)
    objects.push({ kind: 'cyl', x: ox, y: oy + 0.45, z: oz, hx: 1.9, hy: 0.45, hz: 0, tess: 6, yaw: rnd() * Math.PI, color: PLAT[0], tag: 'plat' });
    objects.push({ kind: 'cyl', x: ox, y: oy + 1.05, z: oz, hx: 0.9, hy: 0.15, hz: 0, tess: 6, yaw: rnd() * Math.PI, color: '#ffffff', tag: 'plat' });
    const slots = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
    // pick 4 of the 8 gaps between spawns, never two neighbours, for an even spread
    const chosen: number[] = [];
    for (const s of slots) {
      if (chosen.length >= 4) break;
      if (chosen.some((c) => Math.abs(c - s) === 1 || Math.abs(c - s) === 7)) continue;
      chosen.push(s);
    }
    chosen.forEach((s, k) => {
      const a = (s / 8) * Math.PI * 2 + Math.PI / 8;
      const r = 7.6 + rnd() * 0.8, h = 0.3 + rnd() * 0.35;
      objects.push({ kind: 'cyl', x: ox + Math.cos(a) * r, y: oy + h, z: oz + Math.sin(a) * r, hx: 1.45, hy: h, hz: 0, tess: 6, yaw: rnd() * Math.PI, color: PLAT[(k + 1) % PLAT.length], tag: 'plat' });
    });
    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - 17, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 5, y: oy + 1.2, z: oz + Math.sin(a) * 5 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 17 }, killY: oy - 10 };
  },
};

/** Ground height under (x, z): the highest platform top there, else the floor (or null outside the arena). */
export function coinrainGround(arena: ArenaDef, x: number, z: number): number | null {
  let best: number | null = null;
  for (const o of arena.objects) {
    if (o.collide === false || o.kind !== 'cyl') continue;
    if (o.tag !== 'floor' && o.tag !== 'plat') continue;
    // hexagon: use the inner radius so items never hover over the edge
    const r = o.tess === 6 ? o.hx * 0.86 : o.hx;
    if (Math.hypot(x - o.x, z - o.z) > r) continue;
    const top = o.y + o.hy;
    if (best === null || top > best) best = top;
  }
  return best;
}
