import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Parkour-Rennen: a linear sky course along +Z from the start platform to the goal.
 * Sections: gap jumps -> CP1 -> stepping stones (+ sweeper) -> CP2 -> floating stairs -> CP3
 * -> narrow beams (+ 2 sweepers) -> CP4 -> blinking tiles -> goal.
 * Falling respawns you at your last checkpoint. All coordinates below are relative to ARENA_ORIGIN.
 *
 * Jump budget (shared/movement.ts): ~4.1 m air distance at full speed on flat ground, ~3.3 m when
 * jumping 1 m up. The widest gap here is 3.0 m flat, the up-jumps are 1 m high with 1 m gaps.
 */

export interface ParkourZone { z0: number; z1: number; top: number; hx: number }

/** index 0 = start platform, 1..4 = checkpoints */
export const PARKOUR_CPS: ParkourZone[] = [
  { z0: -36, z1: -31, top: 0, hx: 5 },
  { z0: -17, z1: -13, top: 0, hx: 5 },
  { z0: 0.5, z1: 4.5, top: 0, hx: 5 },
  { z0: 14.5, z1: 18.5, top: 4, hx: 5 },
  { z0: 32.5, z1: 36.5, top: 4, hx: 5 },
];
export const PARKOUR_GOAL: ParkourZone = { z0: 51.3, z1: 57.3, top: 4, hx: 5 };
export const PARKOUR_FINISH_Z = 52.8;

export interface Sweeper { cx: number; cz: number; y: number; half: number; speed: number; phase: number }
/** rotating bars (relative coords; y = bar center height) */
export const PARKOUR_SWEEPERS: Sweeper[] = [
  { cx: 0, cz: -6.4, y: 0.6, half: 5, speed: 1.2, phase: 0 },
  { cx: -1.5, cz: 22, y: 4.45, half: 3.2, speed: 1.5, phase: 0.6 },
  { cx: 1.5, cz: 28.8, y: 4.45, half: 3.2, speed: -1.5, phase: 2.0 },
];
export const SWEEPER_THICK = 0.18;

/** blinking tiles: two checkerboard groups, one of them is always on */
export const BLINK = { period: 3.2, on: 2.0, warn: 0.6 } as const;
export function blinkPhase(group: number, t: number): number {
  const p = (Math.max(0, t) + group * BLINK.period / 2) % BLINK.period;
  return p;
}
export function blinkOn(group: number, t: number): boolean {
  return blinkPhase(group, t) < BLINK.on;
}

export function sweeperYaw(s: Sweeper, t: number): number {
  return s.phase + s.speed * Math.max(0, t);
}

const PLATFORM_COLORS = ['#7fd1ff', '#ffd36e', '#ff9f80', '#9be27a', '#c7a4ff'];
const STONE_COLORS = ['#9be27a', '#7fd1ff', '#ffd36e'];

export const parkour: MinigameDef = {
  info: {
    id: 'parkour',
    name: 'Parkour-Rennen',
    icon: '🏁',
    description: 'Renn, spring und balanciere über den Himmelsparcours ins Ziel! Wer runterfällt, startet am letzten Checkpoint.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    const plat = (x: number, top: number, z0: number, z1: number, hx: number, color: string, tag?: string, hy = 0.4) => {
      objects.push({ kind: 'box', x: ox + x, y: oy + top - hy, z: oz + (z0 + z1) / 2, hx, hy, hz: (z1 - z0) / 2, color, tag });
    };
    const deco = (o: Omit<ArenaObject, 'collide'>) => objects.push({ ...o, x: ox + o.x, y: oy + o.y, z: oz + o.z, collide: false });

    // --- start + checkpoints ---
    PARKOUR_CPS.forEach((c, i) => plat(0, c.top, c.z0, c.z1, c.hx, i === 0 ? '#e9e4d8' : '#c9c2b4', i === 0 ? 'start' : 'cp:' + i));
    // start line
    deco({ kind: 'box', x: 0, y: 0.02, z: -31.3, hx: 5, hy: 0.03, hz: 0.25, color: '#ffffff' });

    // --- section 1: gap jumps (2.5 up / 3.0 / 2.5 down) ---
    plat(0, 0.6, -28.5, -25.5, 4, PLATFORM_COLORS[1]);
    plat(0, 0.6, -22.5, -19.5, 4, PLATFORM_COLORS[2]);

    // --- section 2: stepping stones (hex pillars), 3 staggered rows, 3.8 m apart (= a running jump) ---
    const rows = [-10.2, -6.4, -2.6];
    rows.forEach((z, r) => {
      const xs = r % 2 === 1 ? [-3.6, -1.2, 1.2, 3.6] : [-2.4, 0, 2.4];
      for (const x of xs) {
        const top = Math.round(rnd() * 4) * 0.12;
        const jx = (rnd() - 0.5) * 0.5, jz = (rnd() - 0.5) * 0.3;
        objects.push({
          kind: 'cyl', x: ox + x + jx, y: oy + top - 1.5, z: oz + z + jz, hx: 1.0, hy: 1.5, hz: 0, tess: 6, yaw: Math.PI / 6,
          color: STONE_COLORS[Math.floor(rnd() * STONE_COLORS.length)], tag: 'stone',
        });
      }
    });

    // --- section 3: floating stairs up to CP3 (rise 1 m, gaps 1 m) ---
    plat(0, 1, 5.5, 7.5, 4, PLATFORM_COLORS[3]);
    plat(0, 2, 8.5, 10.5, 4, PLATFORM_COLORS[4]);
    plat(0, 3, 11.5, 13.5, 4, PLATFORM_COLORS[0]);

    // --- section 4: three narrow beams (14 m), each sweeper covers two of them ---
    for (const x of [-3, 0, 3]) plat(x, 4, 18.5, 32.5, 0.35, '#ffd36e', 'beam', 0.25);

    // --- section 5: blinking tiles (checkerboard groups) ---
    const tileRows = [38.8, 42.2, 45.6, 49.0], tileCols = [-3.4, 0, 3.4];
    tileRows.forEach((z, r) => tileCols.forEach((x, c) => {
      const g = (r + c) % 2;
      plat(x, 4, z - 1.1, z + 1.1, 1.1, g ? '#c7a4ff' : '#7fd1ff', 'blink:' + g, 0.3);
    }));

    // --- goal ---
    plat(0, PARKOUR_GOAL.top, PARKOUR_GOAL.z0, PARKOUR_GOAL.z1, PARKOUR_GOAL.hx, '#ffe9a8', 'goal');
    const gt = PARKOUR_GOAL.top;
    // finish line (checkered stripe)
    for (let i = 0; i < 10; i++) {
      for (let j = 0; j < 2; j++) {
        deco({ kind: 'box', x: -4.5 + i, y: gt + 0.02, z: PARKOUR_FINISH_Z - 0.25 + j * 0.5, hx: 0.5, hy: 0.03, hz: 0.25, color: (i + j) % 2 ? '#333344' : '#ffffff' });
      }
    }
    // arch
    for (const sx of [-1, 1]) {
      objects.push({ kind: 'box', x: ox + sx * 5.3, y: oy + gt + 2.4, z: oz + PARKOUR_FINISH_Z, hx: 0.35, hy: 2.4, hz: 0.35, color: '#ff5a5f' });
    }
    deco({ kind: 'box', x: 0, y: gt + 5.0, z: PARKOUR_FINISH_Z, hx: 5.7, hy: 0.35, hz: 0.4, color: '#ff5a5f' });
    for (let i = 0; i < 12; i++) {
      deco({ kind: 'box', x: -5.5 + i, y: gt + 4.45, z: PARKOUR_FINISH_Z, hx: 0.5, hy: 0.2, hz: 0.1, color: i % 2 ? '#333344' : '#ffffff' });
    }

    // --- sweepers: pivot post from below + rotating bar (no collision, hits are checked by the server) ---
    PARKOUR_SWEEPERS.forEach((s, k) => {
      deco({ kind: 'cyl', x: s.cx, y: s.y - 4, z: s.cz, hx: 0.22, hy: 4, hz: 0, tess: 8, color: '#8a8478' });
      deco({ kind: 'cyl', x: s.cx, y: s.y, z: s.cz, hx: 0.4, hy: 0.3, hz: 0, tess: 8, color: '#333344' });
      objects.push({
        kind: 'box', x: ox + s.cx, y: oy + s.y, z: oz + s.cz, hx: s.half, hy: SWEEPER_THICK, hz: SWEEPER_THICK,
        yaw: s.phase, color: '#ff5a5f', collide: false, kinematic: true, tag: 'sweep:' + k,
      });
    });

    // --- clouds far below (pure decoration) ---
    for (let i = 0; i < 14; i++) {
      const x = (rnd() - 0.5) * 50, z = -45 + rnd() * 100, y = -16 - rnd() * 8;
      const r = 2 + rnd() * 3;
      deco({ kind: 'cyl', x, y, z, hx: r, hy: 0.6, hz: 0, tess: 7, color: '#ffffff', yaw: rnd() * 3 });
      deco({ kind: 'cyl', x: x + r * 0.6, y: y + 0.4, z: z + 0.5, hx: r * 0.6, hy: 0.6, hz: 0, tess: 7, color: '#f4f8ff' });
    }

    const st = PARKOUR_CPS[0];
    const spawns = [];
    for (let i = 0; i < 8; i++) spawns.push({ x: ox - 3.5 + i, y: oy + st.top + 1.2, z: oz + (st.z0 + st.z1) / 2 - 0.5 });
    return {
      objects,
      spawns,
      spectator: { x: ox, y: oy + gt + 1.2, z: oz + PARKOUR_GOAL.z1 - 1.5 },
      killY: oy - 8,
      spawnYaw: 0,
    };
  },

  animate(arena, t, set) {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const idx = sweeperIndices(arena);
    for (let k = 0; k < PARKOUR_SWEEPERS.length; k++) {
      const s = PARKOUR_SWEEPERS[k];
      set(idx[k], ox + s.cx, oy + s.y, oz + s.cz, sweeperYaw(s, t));
    }
  },
};

const sweepCache = new WeakMap<ArenaDef, number[]>();
/** arena object index of each sweeper bar (cached per arena) */
export function sweeperIndices(arena: ArenaDef): number[] {
  let r = sweepCache.get(arena);
  if (!r) {
    r = PARKOUR_SWEEPERS.map((_, k) => arena.objects.findIndex((o) => o.tag === 'sweep:' + k));
    sweepCache.set(arena, r);
  }
  return r;
}
