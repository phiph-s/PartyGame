import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';
import { GUN_CONTROLS, rampBox } from './guns.ts';

/*
 * Verräter (Trouble in Terrorist Town): secret roles in a dim two-story mansion.
 * Ground floor: a double-height entrance hall with a grand ramp up to the back gallery, kitchen and
 * library (west), salon and dining room (east); each wing has its own back stair (ramp through a
 * stairwell). Upper floor: bathroom + bedroom (west), study + attic room (east), connected over the
 * gallery. Doors are open gaps, windows are shoot-through gaps with a sill. Garden with hedges,
 * fountain and trees around the house. Furniture and crates vary with the seed.
 *
 * Roles are assigned by the server after the prep phase and only told privately (ctx.emitTo).
 */

export type TttRole = 'T' | 'I' | 'D';
export const ROLE_NAME: Record<TttRole, string> = { T: 'Verräter', I: 'Unschuldig', D: 'Detektiv' };
export const ROLE_COLOR: Record<TttRole, string> = { T: '#ff3b4a', I: '#46d66b', D: '#3d9bff' };

export const TTT = {
  floorY: ARENA_ORIGIN.y + 0.4,
  story: 3.2,
  /** seconds without damage before the roles are given out */
  prep: 5,
  hp: 100,
  detectiveHp: 150,
  /** a living player this close (m) to a body identifies it */
  findDist: 2,
  /** detective from this many players */
  detectiveFrom: 5,
} as const;

export const tttTraitors = (n: number) => (n <= 1 ? 0 : Math.max(1, Math.floor(n / 4)));

/** [center along the wall, width, bottom, top] (bottom/top relative to the wall's base) */
type Hole = [number, number, number, number];
const DOOR = (c: number, w = 1.5): Hole => [c, w, 0, 2.3];
const WIN = (c: number, w = 1.6): Hole => [c, w, 1.0, 2.1];

export const ttt: MinigameDef = {
  info: {
    id: 'ttt',
    name: 'Verräter',
    icon: '🕵️',
    description: 'Ab 4 Spielern: Unter euch sind geheime Verräter! Unschuldige: überlebt und erledigt die Verräter. Verräter: schaltet heimlich alle anderen aus.',
    controls: GUN_CONTROLS,
    duration: 120,
    minPlayers: 4,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x77e11a);
    const F = TTT.floorY, SH = TTT.story, U = F + SH;
    const objects: ArenaObject[] = [];
    const extC = '#7d6d5e', intC = '#9c8a76', intC2 = '#8f8070', floorC = '#6a5140', floorU = '#755a45';
    const woodD = '#4e3628', wood = '#6b4a35', grass = '#4b6a43', hedge = '#36563a', stoneC = '#8c877d';
    const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number, color: string, extra: Partial<ArenaObject> = {}) =>
      objects.push({ kind: 'box', x: ox + x, y, z: oz + z, hx, hy, hz, color, ...extra });
    /** a wall along `axis` at `fixed`, from a0 to a1, base y0, height h, with holes */
    const wall = (axis: 'x' | 'z', fixed: number, a0: number, a1: number, y0: number, h: number, holes: Hole[], color: string, th = 0.3) => {
      const seg = (s0: number, s1: number, b: number, t: number) => {
        if (s1 - s0 < 0.02 || t - b < 0.02) return;
        const c = (s0 + s1) / 2, hl = (s1 - s0) / 2, y = y0 + (b + t) / 2, hy = (t - b) / 2;
        if (axis === 'x') box(c, y, fixed, hl, hy, th / 2, color);
        else box(fixed, y, c, th / 2, hy, hl, color);
      };
      let cur = a0;
      for (const [c, w, b, t] of [...holes].sort((p, q) => p[0] - q[0])) {
        seg(cur, c - w / 2, 0, h);
        if (b > 0) seg(c - w / 2, c + w / 2, 0, b);
        if (t < h) seg(c - w / 2, c + w / 2, t, h);
        cur = c + w / 2;
      }
      seg(cur, a1, 0, h);
    };

    // 0: garden ground
    box(0, oy, 0, 17, 0.4, 15, grass);
    box(0, oy - 1.4, 0, 16, 1, 14, '#5b4a3a', { collide: false });
    // paths (deco)
    box(0, F + 0.006, -12, 1.2, 0.006, 3, stoneC, { collide: false });
    box(0, F + 0.006, 12, 1.0, 0.006, 3, stoneC, { collide: false });
    // house floor
    box(0, F + 0.01, 0, 12, 0.01, 9, floorC, { collide: false });
    // perimeter fence + invisible caps
    const FH = 0.8;
    box(0, F + FH, -15.2, 17.4, FH, 0.2, stoneC); box(0, F + FH, 15.2, 17.4, FH, 0.2, stoneC);
    box(-17.2, F + FH, 0, 0.2, FH, 15, stoneC); box(17.2, F + FH, 0, 0.2, FH, 15, stoneC);
    box(0, F + 9, -15.2, 17.4, 8, 0.2, stoneC, { visible: false }); box(0, F + 9, 15.2, 17.4, 8, 0.2, stoneC, { visible: false });
    box(-17.2, F + 9, 0, 0.2, 8, 15, stoneC, { visible: false }); box(17.2, F + 9, 0, 0.2, 8, 15, stoneC, { visible: false });

    // ---------- exterior walls (per story) ----------
    for (const [y0, up] of [[F, false], [U, true]] as const) {
      wall('x', -9, -12.15, 12.15, y0, SH, up ? [WIN(-8), WIN(0, 3), WIN(8)] : [WIN(-8), DOOR(0, 2.0), WIN(8)], extC);
      wall('x', 9, -12.15, 12.15, y0, SH, up ? [WIN(-8), WIN(0, 2.4), WIN(8)] : [WIN(-8), DOOR(0, 1.6), WIN(8)], extC);
      wall('z', -12, -9, 9, y0, SH, up ? [WIN(-4.5), WIN(4.5)] : [WIN(-4.5), DOOR(4.5)], extC);
      wall('z', 12, -9, 9, y0, SH, up ? [WIN(-4.5), WIN(4.5)] : [DOOR(-4.5), WIN(4.5)], extC);
    }
    // story ledge + roof
    box(0, U, -9.25, 12.4, 0.1, 0.12, '#5e5046', { collide: false });
    box(0, U, 9.25, 12.4, 0.1, 0.12, '#5e5046', { collide: false });
    box(0, F + 2 * SH + 0.15, 0, 12.3, 0.15, 9.3, '#3f3434');
    const ra = 0.5, rl = 9.6 / Math.cos(ra);
    box(0, F + 2 * SH + 0.3 + Math.tan(ra) * 4.8, -4.8, 12.6, 0.15, rl / 2, '#5a3b3b', { collide: false, yaw: Math.PI, pitch: ra });
    box(0, F + 2 * SH + 0.3 + Math.tan(ra) * 4.8, 4.8, 12.6, 0.15, rl / 2, '#5a3b3b', { collide: false, pitch: ra });
    box(-7, F + 2 * SH + 3.6, 2, 0.5, 1.2, 0.5, '#6b5a50', { collide: false }); // chimney

    // ---------- ground floor interior ----------
    wall('z', -4, -9, 9, F, SH, [DOOR(-4.5), DOOR(4.5)], intC);
    wall('z', 4, -9, 9, F, SH, [DOOR(-4.5), DOOR(4.5)], intC);
    wall('x', 0, -12, -4, F, SH, [DOOR(-6)], intC2);
    wall('x', 0, 4, 12, F, SH, [DOOR(6)], intC2);

    // ---------- upper floor: slabs (stairwell holes in both wings), gallery ----------
    const slab = (x0: number, x1: number, z0: number, z1: number) => box((x0 + x1) / 2, U - 0.15, (z0 + z1) / 2, (x1 - x0) / 2, 0.15, (z1 - z0) / 2, floorU);
    slab(-9.6, -4, -9, 9); slab(-12, -9.6, -1.4, 9);
    slab(4, 9.6, -9, 9); slab(9.6, 12, -9, 1.4);
    slab(-4, 4, 5, 9);
    // upstairs walls: hall side with look-down windows, door to the gallery
    wall('z', -4, -9, 9, U, SH, [[-4.5, 2, 0.9, 2.1], [1.5, 2, 0.9, 2.1], DOOR(7)], intC);
    wall('z', 4, -9, 9, U, SH, [[-4.5, 2, 0.9, 2.1], [1.5, 2, 0.9, 2.1], DOOR(7)], intC);
    wall('x', 0, -12, -4, U, SH, [DOOR(-7)], intC2);
    wall('x', 0, 4, 12, U, SH, [DOOR(7)], intC2);
    // gallery rail (gap where the grand ramp arrives), stairwell rails
    box(-2.75, U + 0.5, 5.1, 1.25, 0.5, 0.08, woodD); box(2.75, U + 0.5, 5.1, 1.25, 0.5, 0.08, woodD);
    box(-9.5, U + 0.5, -5.9, 0.08, 0.5, 3.1, woodD); box(9.5, U + 0.5, 5.9, 0.08, 0.5, 3.1, woodD);

    // ---------- stairs ----------
    const rampTo = (x0: number, z0: number, x1: number, z1: number, w: number, color: string) => {
      const r = rampBox(ox + x0, oz + z0, F, ox + x1, oz + z1, U, w, color);
      objects.push(r);
    };
    rampTo(0, -3.8, 0, 5.05, 2.8, '#5d3f2f'); // grand ramp in the hall
    rampTo(-10.8, -8.4, -10.8, -1.35, 2.1, wood); // kitchen back stair
    rampTo(10.8, 8.4, 10.8, 1.35, 2.1, wood); // salon back stair
    // red carpet on the grand ramp + hall rug (deco)
    box(0, F + 0.012, -6.4, 1.3, 0.008, 2.4, '#7a2c34', { collide: false });

    // ---------- hall ----------
    for (const sx of [-1, 1]) {
      objects.push({ kind: 'cyl', x: ox + sx * 2.9, y: F + SH, z: oz + 1.0, hx: 0.35, hy: SH, hz: 0, tess: 8, color: '#a0907a' });
      box(sx * 3.2, F + 0.45, -7.6, 0.45, 0.45, 0.9, woodD); // side tables
      box(sx * 3.2, F + 1.05, -7.6, 0.18, 0.15, 0.18, '#ffd88a', { tag: 'lamp' });
    }
    objects.push({ kind: 'cyl', x: ox, y: F + 2 * SH - 1.2, z: oz - 2.5, hx: 0.7, hy: 0.22, hz: 0, tess: 8, color: '#ffd88a', collide: false, tag: 'lamp' });
    objects.push({ kind: 'cyl', x: ox, y: F + 2 * SH - 0.5, z: oz - 2.5, hx: 0.04, hy: 0.5, hz: 0, tess: 4, color: '#3a3030', collide: false });

    // ---------- furniture (fixed) ----------
    // kitchen
    box(-6.6, F + 0.5, -8.4, 2.2, 0.5, 0.45, '#7b7366');
    box(-7.2, F + 0.42, -4.8, 1.1, 0.42, 0.7, wood);
    // library: shelves (tall cover)
    box(-8.2, F + 1.1, 8.45, 3.2, 1.1, 0.35, woodD);
    box(-8.0, F + 1.1, 3.8, 1.6, 1.1, 0.3, woodD);
    box(-5.2, F + 0.4, 6.2, 0.55, 0.4, 0.55, '#6d3a44');
    // salon
    box(6.8, F + 0.4, 3.9, 1.4, 0.4, 0.5, '#7a3b46');
    box(6.0, F + 0.6, 7.9, 1.0, 0.6, 0.6, '#2e2a2a');
    // dining
    box(8.0, F + 0.42, -4.5, 2.2, 0.42, 0.7, wood);
    box(11.4, F + 1.0, -8.2, 0.45, 1.0, 0.7, woodD);
    // upstairs: bathroom tub, bedroom bed + wardrobe, study desk, attic shelves
    box(-6.6, U + 0.35, -7.8, 1.3, 0.35, 0.6, '#c9c4bb');
    box(-8.0, U + 0.35, 5.6, 1.0, 0.35, 1.4, '#55617d');
    box(-11.5, U + 1.1, 2.4, 0.4, 1.1, 1.0, woodD);
    box(6.8, U + 0.4, 5.2, 1.2, 0.4, 0.5, wood);
    box(8.5, U + 1.0, -8.5, 2.0, 1.0, 0.35, woodD);
    box(0, U + 0.25, 8.4, 1.6, 0.25, 0.35, wood); // gallery bench
    for (const [x, y, z] of [[-11.7, F + 2.2, 0], [11.7, F + 2.2, 0], [-11.7, U + 2.2, 4.5], [11.7, U + 2.2, -4.5], [0, U + 2.4, 8.7]]) {
      box(x, y, z, 0.12, 0.15, 0.12, '#ffd88a', { collide: false, tag: 'lamp' });
    }

    // ---------- seeded crates / plants ----------
    const spots: [number, number, number][] = [
      [-10.6, F, 6.0], [-5.0, F, -2.0], [-8.4, F, -1.4], [5.0, F, 2.0], [10.6, F, -2.4], [6.4, F, -7.9],
      [-6.0, U, -3.0], [-10.8, U, 7.6], [5.4, U, 1.2], [10.8, U, -1.0], [6.0, U, -4.5], [-5.2, U, 1.8],
    ];
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
    const nCrates = 5 + Math.floor(rnd() * 3);
    for (let i = 0; i < nCrates; i++) {
      const [x, y, z] = spots[i];
      const tall = rnd() < 0.4;
      box(x, y + (tall ? 0.8 : 0.45), z, 0.5, tall ? 0.8 : 0.45, 0.5, tall ? '#6a5a48' : '#8a6a40', { yaw: rnd() * 0.8 });
    }

    // ---------- garden ----------
    objects.push({ kind: 'cyl', x: ox, y: F + 0.4, z: oz - 12.2, hx: 1.5, hy: 0.4, hz: 0, tess: 8, color: stoneC });
    objects.push({ kind: 'cyl', x: ox, y: F + 1.0, z: oz - 12.2, hx: 0.3, hy: 0.6, hz: 0, tess: 6, color: stoneC });
    objects.push({ kind: 'cyl', x: ox, y: F + 0.81, z: oz - 12.2, hx: 1.3, hy: 0.01, hz: 0, tess: 8, color: '#3f6286', collide: false });
    for (const sx of [-1, 1]) {
      box(sx * 9, F + 0.55, -12.5, 2.5, 0.55, 0.45, hedge);
      box(sx * 15.6, F + 0.55, 0, 0.45, 0.55, 5, hedge);
      box(sx * 6, F + 0.55, 12.6, 2.5, 0.55, 0.45, hedge);
    }
    const trees: [number, number][] = [[-14.5, -6.5], [14.5, 7], [-14, 11.5], [13.5, -12.5], [-3.5, 13.2], [9.5, 12.8]];
    for (const [x, z] of trees) {
      if (rnd() < 0.2) continue;
      const h = 2.2 + rnd() * 1.2;
      objects.push({ kind: 'cyl', x: ox + x, y: F + h / 2, z: oz + z, hx: 0.28, hy: h / 2, hz: 0, tess: 6, color: '#4a3526' });
      objects.push({ kind: 'cyl', x: ox + x, y: F + h + 0.8, z: oz + z, hx: 1.5, hy: 0.9, hz: 0, tess: 6, color: '#2f5a36', collide: false });
      objects.push({ kind: 'cyl', x: ox + x, y: F + h + 1.9, z: oz + z, hx: 0.9, hy: 0.5, hz: 0, tess: 6, color: '#3a6a40', collide: false });
    }
    // garden shed (back right): closed box as cover
    box(13.8, F + 1.2, 11.6, 1.6, 1.2, 1.4, '#5b4636');
    box(13.8, F + 2.5, 11.6, 1.8, 0.12, 1.6, '#3f3434', { collide: false });

    // spectator platform (out players fly freely anyway)
    box(0, oy + 16, -22, 5, 0.3, 2.2, '#c9c2b4', { tag: 'spectator' });

    const S = F + 1.0;
    const spawns = [
      { x: ox - 2.0, y: S, z: oz - 7.0 }, { x: ox + 4.5, y: S, z: oz - 11.5 }, { x: ox + 2.0, y: S, z: oz - 7.0 }, { x: ox - 4.5, y: S, z: oz - 11.5 },
      { x: ox - 2.6, y: S, z: oz - 1.8 }, { x: ox + 13.5, y: S, z: oz - 12.0 }, { x: ox + 2.6, y: S, z: oz - 1.8 }, { x: ox - 13.5, y: S, z: oz - 12.0 },
    ];
    return { objects, spawns, spectator: { x: ox, y: oy + 17.5, z: oz - 22 }, killY: oy - 10, spawnYaw: 0 };
  },
};
