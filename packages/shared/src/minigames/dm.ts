import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';
import { GUN_CONTROLS, rampBox } from './guns.ts';
import type { Vec3 } from '../items.ts';

/*
 * Deathmatch: everyone against everyone in a compact ruined courtyard ("Ruinenhof"), 4-fold
 * rotationally symmetric (fair): four corner towers (2.6 m) with ramps along the walls, a stepped
 * octagon plaza with a broken well in the middle, broken walls / pillars / rubble as cover and two
 * wooden walkways (inside the wall ramps) linking towers (north+south or east+west, from the seed) plus seeded rubble.
 * Rifle + shotgun (keys 1/2), respawn after 2 s at the spawn farthest from everyone else.
 */

export const DM = {
  floorY: ARENA_ORIGIN.y + 0.4,
  half: 15,
  towerTop: 2.6,
  hp: 100,
  respawn: 2.0,
  protect: 1.6,
} as const;

/** kills needed to win early */
export function dmTarget(n: number): number {
  return Math.min(15, 5 + 2 * Math.max(1, n));
}

/** rotate (x, z) around the center by k quarter turns */
const rot = (x: number, z: number, k: number): [number, number] => {
  for (let i = 0; i < (k & 3); i++) [x, z] = [-z, x];
  return [x, z];
};

/** all respawn points (capsule centers): 4 tower tops, 4 wall middles, 4 plaza diagonals */
export function dmSpawns(): Vec3[] {
  const { x: ox, z: oz } = ARENA_ORIGIN;
  const F = DM.floorY;
  const out: Vec3[] = [];
  for (let k = 0; k < 4; k++) {
    const [tx, tz] = rot(11.4, 11.4, k);
    out.push({ x: ox + tx, y: F + DM.towerTop + 1.0, z: oz + tz });
    const [sx, sz] = rot(13.2, 0, k);
    out.push({ x: ox + sx, y: F + 1.0, z: oz + sz });
    const [dx, dz] = rot(7.0, -7.0, k);
    out.push({ x: ox + dx, y: F + 1.0, z: oz + dz });
  }
  return out;
}

export const dm: MinigameDef = {
  info: {
    id: 'dm',
    name: 'Deathmatch',
    icon: '💀',
    description: 'Jeder gegen jeden! Wer zuerst genug Abschüsse hat – oder am Ende die meisten – gewinnt.',
    controls: GUN_CONTROLS,
    duration: 90,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x5d1a77);
    const F = DM.floorY, H = DM.half, T = DM.towerTop;
    const objects: ArenaObject[] = [];
    const stone = '#d8c7a3', stoneD = '#b8a47e', stoneL = '#e9dcc0', moss = '#8fbf6a', wood = '#a87a4f', woodD = '#86603c';
    // 0: floor
    objects.push({ kind: 'box', x: ox, y: oy, z: oz, hx: H, hy: 0.4, hz: H, color: '#cbbd9c' });
    objects.push({ kind: 'box', x: ox, y: oy - 1.4, z: oz, hx: H - 1, hy: 1, hz: H - 1, color: '#9b8c6c', collide: false });
    // floor tiles pattern (deco): cross paths
    objects.push({ kind: 'box', x: ox, y: F + 0.006, z: oz, hx: 1.4, hy: 0.006, hz: H - 0.4, color: stoneL, collide: false });
    objects.push({ kind: 'box', x: ox, y: F + 0.006, z: oz, hx: H - 0.4, hy: 0.006, hz: 1.4, color: stoneL, collide: false });

    /** add an object 4 times, rotated around the center (yaw follows) */
    const quad = (o: ArenaObject) => {
      for (let k = 0; k < 4; k++) {
        const [x, z] = rot(o.x - ox, o.z - oz, k);
        objects.push({ ...o, x: ox + x, z: oz + z, yaw: (o.yaw ?? 0) - k * Math.PI / 2 });
      }
    };
    /** add an object twice (point mirror), for the rotated walkway set */
    const pair = (o: ArenaObject, k: number) => {
      for (const kk of [k, k + 2]) {
        const [x, z] = rot(o.x - ox, o.z - oz, kk);
        objects.push({ ...o, x: ox + x, z: oz + z, yaw: (o.yaw ?? 0) - kk * Math.PI / 2 });
      }
    };

    // --- perimeter: ruined walls (3.2 m) with deco merlons, invisible caps ---
    const WH = 1.6;
    quad({ kind: 'box', x: ox, y: F + WH, z: oz + H + 0.35, hx: H + 0.7, hy: WH, hz: 0.35, color: stoneD });
    quad({ kind: 'box', x: ox, y: F + 9, z: oz + H + 0.35, hx: H + 0.7, hy: 6, hz: 0.35, color: stoneD, visible: false });
    for (const mx of [-11, -6.5, -2, 4, 8.5]) {
      quad({ kind: 'box', x: ox + mx, y: F + WH * 2 + 0.35, z: oz + H + 0.35, hx: 0.7, hy: 0.35, hz: 0.42, color: stoneD, collide: false });
    }
    // moss strips at the wall foot
    quad({ kind: 'box', x: ox + 3, y: F + 0.15, z: oz + H - 0.15, hx: 5, hy: 0.15, hz: 0.15, color: moss, collide: false });

    // --- corner towers: 4.2×4.2 block, ramp along the wall (counter-clockwise), broken parapet ---
    quad({ kind: 'box', x: ox + 12.2, y: F + T / 2, z: oz + 12.2, hx: 2.8, hy: T / 2, hz: 2.8, color: '#c9b48a' });
    quad({ kind: 'box', x: ox + 12.2, y: F + T + 0.01, z: oz + 12.2, hx: 2.6, hy: 0.01, hz: 2.6, color: stoneL, collide: false });
    quad(rampBox(ox + 13.4, oz + 2.4, F, ox + 13.4, oz + 9.4, F + T, 2.4, stone));
    // cover block on each tower top (the edges stay free for ramps and walkways)
    quad({ kind: 'box', x: ox + 10.5, y: F + T + 0.5, z: oz + 13.6, hx: 0.55, hy: 0.5, hz: 0.55, color: stoneD, yaw: 0.3 });
    // a broken column on each tower (tall cover)
    quad({ kind: 'cyl', x: ox + 13.6, y: F + T + 1.1, z: oz + 13.6, hx: 0.45, hy: 1.1, hz: 0, tess: 6, color: stoneL });

    // --- central plaza: two octagon steps + a broken well ---
    objects.push({ kind: 'cyl', x: ox, y: F + 0.175, z: oz, hx: 5.4, hy: 0.175, hz: 0, tess: 8, color: stone });
    objects.push({ kind: 'cyl', x: ox, y: F + 0.35 + 0.175, z: oz, hx: 3.9, hy: 0.175, hz: 0, tess: 8, color: stoneL });
    objects.push({ kind: 'cyl', x: ox, y: F + 0.7 + 0.5, z: oz, hx: 1.3, hy: 0.5, hz: 0, tess: 8, color: stoneD });
    objects.push({ kind: 'cyl', x: ox, y: F + 1.7 + 0.01, z: oz, hx: 1.0, hy: 0.02, hz: 0, tess: 8, color: '#5b7fa6', collide: false });
    // four broken arches around the well (pillar + lintel stub)
    quad({ kind: 'cyl', x: ox + 2.6, y: F + 0.7 + 1.1, z: oz + 2.6, hx: 0.35, hy: 1.1, hz: 0, tess: 6, color: stoneL });
    quad({ kind: 'box', x: ox + 2.6, y: F + 0.7 + 2.35, z: oz + 1.9, hx: 0.4, hy: 0.18, hz: 1.0, color: stone, collide: false });

    // --- mid-ring cover: broken L-walls between towers and plaza ---
    quad({ kind: 'box', x: ox + 7.5, y: F + 1.0, z: oz + 2.6, hx: 0.3, hy: 1.0, hz: 1.6, color: stoneD });
    quad({ kind: 'box', x: ox + 8.4, y: F + 0.55, z: oz + 1.2, hx: 1.2, hy: 0.55, hz: 0.3, color: stoneD });
    // low wall (vault over it) near each wall middle
    quad({ kind: 'box', x: ox + 3.8, y: F + 0.45, z: oz + 7.8, hx: 1.8, hy: 0.45, hz: 0.28, color: stone });
    // pillars
    quad({ kind: 'cyl', x: ox - 4.6, y: F + 1.4, z: oz + 7.4, hx: 0.55, hy: 1.4, hz: 0, tess: 6, color: stoneL });

    // --- walkways linking towers along two opposite sides (seeded orientation) ---
    const wk = rnd() < 0.5 ? 0 : 1;
    pair({ kind: 'box', x: ox, y: F + T - 0.15, z: oz + 10.7, hx: 9.6, hy: 0.15, hz: 1.1, color: wood }, wk);
    for (const px of [-5, 0, 5]) pair({ kind: 'cyl', x: ox + px, y: F + (T - 0.3) / 2, z: oz + 10.7, hx: 0.3, hy: (T - 0.3) / 2, hz: 0, tess: 6, color: woodD }, wk);
    // rail pieces as cover on the walkway (inner side)
    pair({ kind: 'box', x: ox - 3, y: F + T + 0.35, z: oz + 9.68, hx: 1.3, hy: 0.35, hz: 0.08, color: woodD }, wk);
    pair({ kind: 'box', x: ox + 3.6, y: F + T + 0.35, z: oz + 9.68, hx: 1.3, hy: 0.35, hz: 0.08, color: woodD }, wk);

    // --- seeded rubble: crates / stone blocks on free spots (4-fold) ---
    const spots: [number, number][] = [[5.5, 4.2], [10.2, 6.0], [-1.0, 6.5], [9.6, -3.4], [6.2, 11.5], [-7.0, 4.0], [11.0, 1.9]];
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
    const nExtra = 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < nExtra; i++) {
      const [sx, sz] = spots[i];
      const tall = rnd() < 0.35;
      const crate = rnd() < 0.5;
      quad({
        kind: 'box', x: ox + sx, y: F + (tall ? 0.85 : 0.5), z: oz + sz, hx: 0.55, hy: tall ? 0.85 : 0.5, hz: 0.55,
        color: crate ? '#f0a35e' : tall ? '#7fd1ff' : stoneD, yaw: rnd() * 0.8,
      });
    }
    // banners on the walls (deco, colorful)
    const bannerC = ['#ff9f80', '#7fd1ff', '#ffd36e', '#9be27a'];
    for (let k = 0; k < 4; k++) {
      const [x, z] = rot(0, H - 0.02, k);
      objects.push({ kind: 'box', x: ox + x, y: F + 2.2, z: oz + z, hx: k % 2 ? 0.04 : 0.9, hy: 0.9, hz: k % 2 ? 0.9 : 0.04, color: bannerC[k], collide: false });
    }

    // spectator balcony
    objects.push({ kind: 'box', x: ox, y: oy + 12, z: oz - H - 6, hx: 6, hy: 0.3, hz: 2.2, color: '#c9c2b4', tag: 'spectator' });

    // start spawns: spread out (tower, opposite wall middle, ...)
    const all = dmSpawns(); // [t0, s0, d0, t1, s1, d1, ...] per quarter turn
    const order = [0, 7, 3, 10, 6, 1, 9, 4];
    const spawns = order.map((i) => all[i]);
    return { objects, spawns, spectator: { x: ox, y: oy + 13.5, z: oz - H - 6 }, killY: oy - 10 };
  },
};
