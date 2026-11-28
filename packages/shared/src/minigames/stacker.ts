import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Turmbauer: every player stands on their own balcony and stacks a tower in front of them.
 * A block slides back and forth above the tower; a click drops it. Only the overlap with the
 * block below stays, the overhang falls away. Perfect drops keep the full size.
 *
 * The tower is purely visual (client meshes). It sinks by one layer per drop, so the top
 * always stays at the same comfortable height in front of the player.
 */

export const STACKER = {
  duration: 50,
  /** base block edge length */
  base: 2.4,
  /** layer height */
  h: 0.45,
  /** slider swings ±amp around the block below */
  amp: 2.9,
  /** slider speed (m/s) for layer 1, + per layer, cap */
  speed0: 2.4,
  speedInc: 0.13,
  speedMax: 6.8,
  /** |offset| below this counts as perfect */
  perfectTol: 0.14,
  /** overlap below this counts as a miss */
  minOverlap: 0.05,
  /** a perfect streak from this length on grows the block back a bit */
  regrowStreak: 3,
  regrow: 0.15,
  /** pause before the next slider starts moving */
  pause: 0.35,
  missPause: 1.2,
  /**
   * The server evaluates the slider this much in the past (network + input queue delay):
   * starts at lagComp, then learns each player's constant delay from the signed timing
   * error of their drops (clamped to minBias..maxBias seconds).
   */
  lagComp: 0.04,
  minBias: -0.05,
  maxBias: 0.2,
  /** how many top layers the server sends / the client shows */
  sendLayers: 20,
  playerRing: 16,
  towerRing: 9,
  /** top surface of the placed tower, relative to ARENA_ORIGIN.y */
  topY: -0.7,
} as const;

/** slot order: few players stand next to each other */
const SLOT_ORDER = [0, 1, 7, 2, 6, 3, 5, 4];
export const STACK_COLORS = ['#ff9f80', '#7fd1ff', '#9be27a', '#ffd36e', '#c58cff', '#ff7fb6', '#6fe0c8', '#ffb35c'];

/** angle of the slot for spawn index i (0 = +Z) */
export function stackAngle(i: number): number { return (SLOT_ORDER[i % 8] / 8) * Math.PI * 2; }

/** tower frame for spawn index i: centre (x, z) and its yaw (local x axis = u, local z axis = v) */
export function towerFrame(i: number): { x: number; z: number; yaw: number; ux: number; uz: number; vx: number; vz: number } {
  const a = stackAngle(i);
  const yaw = a + Math.PI / 4; // diamond-shaped to the viewer: both axes are equally easy to judge
  return {
    x: ARENA_ORIGIN.x + Math.sin(a) * STACKER.towerRing,
    z: ARENA_ORIGIN.z + Math.cos(a) * STACKER.towerRing,
    yaw,
    ux: Math.cos(yaw), uz: -Math.sin(yaw),
    vx: Math.sin(yaw), vz: Math.cos(yaw),
  };
}

export function sliderSpeed(n: number): number {
  return Math.min(STACKER.speedMax, STACKER.speed0 + STACKER.speedInc * Math.max(0, n - 1));
}
/** axis of layer n: 0 = u, 1 = v */
export function sliderAxis(n: number): 0 | 1 { return (n % 2) as 0 | 1; }
/** side the slider of layer n starts from */
export function sliderSide(n: number): 1 | -1 { return n % 4 < 2 ? -1 : 1; }

/** offset of the slider of layer n (relative to the block below, along its axis) at time t */
export function sliderOffset(n: number, t: number, t0: number): number {
  const A = STACKER.amp;
  const side = sliderSide(n);
  if (t <= t0) return side * A;
  const d = ((t - t0) * sliderSpeed(n)) % (4 * A);
  const p = d < 2 * A ? -A + d : 3 * A - d;
  return side * p;
}

/**
 * Public state per player: n = placed layers (without the base), pf = perfect drops,
 * t0 = when the current slider started (play time), L = top layers [cu, cv, su, sv] flat,
 * oldest first (the last entry is the top; index of the first = n + 1 - L.length/4), ms = misses,
 * v = action counter (drops + misses) so the client can tell old states from new ones.
 * A miss costs the top block.
 */
export interface StackPlayer { n: number; pf: number; ms: number; v: number; t0: number; L: number[] }
export interface StackState { p: Record<number, StackPlayer> }

export const stacker: MinigameDef = {
  info: {
    id: 'stacker',
    name: 'Turmbauer',
    icon: '🏗️',
    description: 'Stapel den höchsten Turm! Klick lässt den gleitenden Block fallen – nur was auf dem Block darunter liegt, bleibt. Perfekt = volle Größe und +1, daneben = oberster Block bricht ab.',
    controls: 'Linksklick Block fallen lassen · Maus umschauen',
    duration: STACKER.duration,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const S = STACKER;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };

    // plaza deep below (towers sink towards it)
    add({ kind: 'cyl', x: ox, y: oy - 26, z: oz, hx: 22, hy: 0.6, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4', collide: false });
    add({ kind: 'cyl', x: ox, y: oy - 25.3, z: oz, hx: 19, hy: 0.12, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#9be27a', collide: false });

    // spectator platform in the centre, above the towers
    add({ kind: 'cyl', x: ox, y: oy + 4.6, z: oz, hx: 3.2, hy: 0.3, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4', tag: 'spectator' });
    add({ kind: 'cyl', x: ox, y: oy + 4.95, z: oz, hx: 2.6, hy: 0.06, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#fff4e0', collide: false });
    add({ kind: 'cyl', x: ox, y: oy - 6, z: oz, hx: 0.5, hy: 10.3, hz: 0, tess: 8, color: '#5b6cd6', collide: false });
    add({ kind: 'cyl', x: ox, y: oy + 7.6, z: oz, hx: 0.12, hy: 2.4, hz: 0, tess: 6, color: '#fff4e0', collide: false });
    add({ kind: 'box', x: ox + 0.8, y: oy + 9.4, z: oz, hx: 0.7, hy: 0.4, hz: 0.04, color: '#ff5a5f', collide: false });
    // spectator railing (invisible)
    for (let k = 0; k < 8; k++) {
      const b = (k / 8) * Math.PI * 2 + Math.PI / 8;
      add({ kind: 'box', x: ox + Math.sin(b) * 3.05, y: oy + 6, z: oz + Math.cos(b) * 3.05, hx: 1.3, hy: 1.2, hz: 0.1, yaw: b, color: '#ffffff', visible: false });
    }

    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = stackAngle(i);
      const sx = Math.sin(a), sz = Math.cos(a);
      const px = ox + sx * S.playerRing, pz = oz + sz * S.playerRing;
      const col = STACK_COLORS[SLOT_ORDER[i]];
      // balcony: hexagon column + a lip towards the tower
      add({ kind: 'cyl', x: px, y: oy - 1.6, z: pz, hx: 1.3, hy: 2.0, hz: 0, tess: 6, yaw: a, color: col, tag: 'ped:' + i });
      add({ kind: 'cyl', x: px, y: oy - 3.8, z: pz, hx: 0.6, hy: 0.4, hz: 0, tess: 6, yaw: a, color: '#fff4e0', collide: false });
      add({ kind: 'box', x: px - sx * 1.25, y: oy + 0.25, z: pz - sz * 1.25, hx: 0.9, hy: 0.25, hz: 0.12, yaw: a, color: '#fff4e0', collide: false });
      // tower guide: two thin poles left and right of the tower slot, with a lamp on top
      const tf = towerFrame(i);
      for (const side of [-1, 1]) {
        const qx = tf.x + Math.cos(a) * side * 3.4, qz = tf.z - Math.sin(a) * side * 3.4;
        add({ kind: 'cyl', x: qx, y: oy - 3.2, z: qz, hx: 0.12, hy: 4.6, hz: 0, tess: 6, color: '#fff4e0', collide: false });
        add({ kind: 'cyl', x: qx, y: oy + 1.6, z: qz, hx: 0.3, hy: 0.22, hz: 0, tess: 6, color: col, collide: false });
      }
      // cage: four walls + a lid
      const h = 1.6, d = 1.2;
      for (let k = 0; k < 4; k++) {
        const b = a + (k * Math.PI) / 2;
        add({ kind: 'box', x: px + Math.sin(b) * d, y: oy + 0.4 + h, z: pz + Math.cos(b) * d, hx: d, hy: h, hz: 0.08, yaw: b, color: '#ffffff', visible: false });
      }
      add({ kind: 'box', x: px, y: oy + 0.4 + h * 2, z: pz, hx: d, hy: 0.08, hz: d, yaw: a, color: '#ffffff', visible: false });
      spawns.push({ x: px, y: oy + 1.5, z: pz });
    }
    // floating bunting between the balconies
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      const r = S.playerRing + 0.4;
      add({ kind: 'cyl', x: ox + Math.sin(a) * r, y: oy - 0.8, z: oz + Math.cos(a) * r, hx: 0.12, hy: 2.6, hz: 0, tess: 6, color: '#fff4e0', collide: false });
      add({ kind: 'cyl', x: ox + Math.sin(a) * r, y: oy + 1.9, z: oz + Math.cos(a) * r, hx: 0.3, hy: 0.2, hz: 0, tess: 6, color: STACK_COLORS[Math.floor(rnd() * STACK_COLORS.length)], collide: false });
    }
    // a few clouds far below for depth
    for (let i = 0; i < 10; i++) {
      const a = rnd() * Math.PI * 2, r = 24 + rnd() * 14;
      add({ kind: 'cyl', x: ox + Math.sin(a) * r, y: oy - 8 - rnd() * 10, z: oz + Math.cos(a) * r, hx: 2 + rnd() * 2.5, hy: 0.5 + rnd() * 0.4, hz: 0, tess: 7, yaw: rnd() * 3, color: '#ffffff', collide: false });
    }

    return { objects, spawns, spectator: { x: ox, y: oy + 6.4, z: oz }, killY: oy - 12 };
  },
};
