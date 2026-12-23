import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type TurretSpot } from './types.ts';
import { rampBox } from './guns.ts';
import type { Vec3 } from '../items.ts';

/*
 * The two Deathmatch arenas (the seed picks one, see dm.ts). Coordinates here are relative to the
 * arena center, heights relative to the floor top.
 *  - Sturmfeste (56 × 56 m, 4-fold symmetric): a keep with a turret on top in the middle, four corner
 *    towers (two with turrets), wall walks on two sides, houses, market stalls and trees; every side
 *    has its own color (roofs, banners, flags).
 *  - Containerhafen (68 × 46 m, point symmetric): two warehouses with a turret on each roof, a crane
 *    deck with a turret in the middle, container stacks; a ship north and a lighthouse south.
 */

export const DM_FLOOR = ARENA_ORIGIN.y + 0.4;

export const DM_MAPS = ['festung', 'hafen'] as const;
export type DmMapId = (typeof DM_MAPS)[number];
export const DM_MAP_NAME: Record<DmMapId, string> = { festung: 'Sturmfeste', hafen: 'Containerhafen' };

export function dmMapOf(arena: ArenaDef): DmMapId {
  return arena.objects[0]?.tag === 'map:hafen' ? 'hafen' : 'festung';
}

type Extra = Partial<Omit<ArenaObject, 'kind' | 'x' | 'y' | 'z' | 'color'>>;
const DECO: Extra = { collide: false };

/** quarter turns of (x, z) around the center */
const rot = (x: number, z: number, k: number): [number, number] => {
  for (let i = 0; i < (k & 3); i++) [x, z] = [-z, x];
  return [x, z];
};

class Builder {
  readonly objects: ArenaObject[] = [];
  readonly turrets: TurretSpot[] = [];
  private copies: [turns: number, color: number][] = [[0, 0]];

  /** box from height y0 to y1, centered at (x, z) */
  box(x: number, z: number, y0: number, y1: number, hx: number, hz: number, color: string | string[], extra: Extra = {}) {
    this.add({ kind: 'box', x, y: (y0 + y1) / 2, z, hx, hy: (y1 - y0) / 2, hz, ...extra }, color);
  }

  /** prism / cylinder of radius r from y0 to y1 */
  cyl(x: number, z: number, y0: number, y1: number, r: number, tess: number, color: string | string[], extra: Extra = {}) {
    this.add({ kind: 'cyl', x, y: (y0 + y1) / 2, z, hx: r, hy: (y1 - y0) / 2, hz: 0, tess, ...extra }, color);
  }

  ramp(x0: number, z0: number, h0: number, x1: number, z1: number, h1: number, w: number, color: string) {
    const r = rampBox(x0, z0, h0, x1, z1, h1, w, color);
    this.add(r, color);
  }

  turret(x: number, z: number, y: number, yaw: number) {
    for (const [k] of this.copies) {
      const [rx, rz] = rot(x, z, k);
      this.turrets.push({ x: ARENA_ORIGIN.x + rx, y: DM_FLOOR + y, z: ARENA_ORIGIN.z + rz, yaw: yaw - k * Math.PI / 2 });
    }
  }

  private add(o: Omit<ArenaObject, 'color'> & { color?: string }, color: string | string[]) {
    for (const [k, c] of this.copies) {
      const [x, z] = rot(o.x, o.z, k);
      this.objects.push({
        ...o, x: ARENA_ORIGIN.x + x, y: DM_FLOOR + o.y, z: ARENA_ORIGIN.z + z, yaw: (o.yaw ?? 0) - k * Math.PI / 2,
        color: typeof color === 'string' ? color : color[c % color.length],
      });
    }
  }

  private with(copies: [number, number][], build: () => void) {
    const prev = this.copies;
    this.copies = copies;
    build();
    this.copies = prev;
  }

  /** everything built inside appears 4 times around the center; color arrays pick per side */
  quad(build: () => void) { this.with([[0, 0], [1, 1], [2, 2], [3, 3]], build); }
  /** everything built inside appears twice (point mirror); color arrays pick per half */
  pair(build: () => void, k = 0) { this.with([[k, 0], [k + 2, 1]], build); }
}

/** capsule centers standing on height y */
const standing = (x: number, z: number, y: number): Vec3 => ({ x: ARENA_ORIGIN.x + x, y: DM_FLOOR + y + 1.0, z: ARENA_ORIGIN.z + z });

/** perimeter: invisible wall from the floor up to jumping heights */
function barrier(b: Builder, hx: number, hz: number) {
  const inv: Extra = { visible: false };
  b.pair(() => {
    b.box(0, hz + 0.4, 0, 16, hx + 0.8, 0.4, '#000000', inv);
    b.box(hx + 0.4, 0, 0, 16, 0.4, hz, '#000000', inv);
  });
}

/** low ring of sandbags around a turret spot (walkable: below the auto-step height) */
function sandbags(b: Builder, x: number, z: number, y: number) {
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const tone = i % 2 ? '#c9ae78' : '#b89c66';
    b.box(x + Math.sin(a) * 2.45, z + Math.cos(a) * 2.45, y, y + 0.3, 0.62, 0.24, tone, { yaw: a });
    b.box(x + Math.sin(a + 0.33) * 2.45, z + Math.cos(a + 0.33) * 2.45, y + 0.3, y + 0.34, 0.3, 0.2, '#d8c08c', { yaw: a + 0.33, collide: false });
  }
}

function crate(b: Builder, x: number, z: number, y: number, s: number, yaw = 0) {
  b.box(x, z, y, y + 2 * s, s, s, '#c98a4b', { yaw });
  b.box(x, z, y + 2 * s - 0.12, y + 2 * s + 0.02, s + 0.04, s + 0.04, '#8a5a2e', { yaw, collide: false });
  b.box(x, z, y + 0.02, y + 0.14, s + 0.04, s + 0.04, '#8a5a2e', { yaw, collide: false });
}

function barrel(b: Builder, x: number, z: number, y: number, color: string | string[]) {
  b.cyl(x, z, y, y + 1.15, 0.45, 8, color);
  b.cyl(x, z, y + 0.25, y + 0.35, 0.48, 8, '#3c4148', DECO);
  b.cyl(x, z, y + 0.8, y + 0.9, 0.48, 8, '#3c4148', DECO);
}

// ------------------------------------------------------------------------------------ Sturmfeste

const SIDE = ['#e2555a', '#57b26a', '#efb93c', '#4b92d8'];
const SIDE_DARK = ['#a93a44', '#37804a', '#b9862a', '#33689f'];

export function buildFestung(rnd: () => number): ArenaDef {
  const b = new Builder();
  const H = 28, TH = 3.0, KEEP = 3.4;
  const stone = '#d6c6a2', stoneD = '#a9977a', stoneL = '#eadfc4', wood = '#a87a4f', woodD = '#77522f';

  // ---- ground ----
  b.box(0, 0, -0.8, 0, H, H, '#bfae88', { tag: 'map:festung' });
  b.box(0, 0, -2.8, -0.8, H - 1, H - 1, '#8d7d60', DECO);
  b.box(0, 0, -5, -2.8, H - 7, H - 7, '#75664d', DECO);
  b.box(0, 0, 0, 0.011, 2.2, H - 0.1, stoneL, DECO);
  b.box(0, 0, 0, 0.012, H - 0.1, 2.2, stoneL, DECO);
  b.cyl(0, 0, 0, 0.016, 11.5, 8, '#cdbc97', DECO);
  b.cyl(0, 0, 0, 0.02, 10, 8, stoneL, DECO);
  b.quad(() => {
    b.box(14.5, 14.5, 0, 0.008, 9, 9, '#9fc070', DECO);
    b.box(14.5, 14.5, 0.008, 0.012, 7.5, 7.5, '#a9ca78', DECO);
    for (const [x, z] of [[3.6, 13.5], [-3.4, 17], [3.2, 21], [-3.8, 24], [13, 3.4], [19, -3.5]]) {
      b.box(x, z, 0, 0.018, 0.55, 0.4, '#c4b28d', { collide: false, yaw: x * 0.7 });
    }
  });

  // ---- outer walls with merlons, a gate and banners in the side's color ----
  b.quad(() => {
    b.box(0, H + 0.5, -0.8, 3.6, H + 1, 0.5, stoneD);
    b.box(0, H + 0.5, 3.6, 3.8, H + 1, 0.62, stone, DECO);
    for (let x = -24.5; x <= 25; x += 3.5) b.box(x, H + 0.5, 3.8, 4.5, 0.85, 0.55, stoneD, DECO);
    for (const x of [-15, -8, 8, 15]) {
      b.box(x, H - 0.2, 0, 3.0, 0.55, 0.22, stone);
      b.box(x, H - 0.24, 3.0, 3.25, 0.7, 0.3, stoneL, DECO);
    }
    // gate (closed) under a stone arch
    b.box(0, H - 0.04, 0, 2.7, 1.6, 0.06, woodD, DECO);
    for (const x of [-1.1, -0.37, 0.37, 1.1]) b.box(x, H - 0.11, 0, 2.7, 0.04, 0.02, '#4e341d', DECO);
    b.box(0, H - 0.12, 1.0, 1.15, 1.6, 0.03, '#4a4e57', DECO);
    b.box(-1.9, H - 0.2, 0, 2.7, 0.35, 0.25, stoneL, DECO);
    b.box(1.9, H - 0.2, 0, 2.7, 0.35, 0.25, stoneL, DECO);
    b.box(0, H - 0.2, 2.7, 3.2, 2.3, 0.3, stoneL, DECO);
    for (const x of [-4.2, 4.2]) {
      b.box(x, H - 0.06, 1.1, 3.1, 0.8, 0.05, SIDE, DECO);
      b.box(x, H - 0.1, 3.1, 3.22, 0.95, 0.08, woodD, DECO);
      b.box(x, H - 0.08, 1.9, 2.4, 0.3, 0.05, '#fff3d6', DECO);
    }
  });
  barrier(b, H, H);

  // ---- corner towers (platform 3 m) with a ramp along the wall ----
  b.quad(() => {
    b.box(24, 24, 0, TH, 4, 4, '#c2ad84');
    b.box(24, 24, TH - 0.22, TH + 0.012, 4.06, 4.06, stone, DECO);
    b.box(24, 24, TH + 0.012, TH + 0.022, 3.6, 3.6, stoneL, DECO);
    for (const z of [22, 26]) b.box(19.97, z, 1.1, 1.9, 0.04, 0.18, '#5a4a36', DECO);
    b.box(20.9, 19.97, 1.1, 1.9, 0.18, 0.04, '#5a4a36', DECO);
    // the ramp stays clear of the wall walk (which runs along the wall on two sides)
    b.ramp(23.3, 11, 0, 23.3, 20, TH, 2.6, stone);
    b.box(21.8, 14, 0, 0.9, 0.12, 2.4, stoneD);
    // parapets towards the courtyard (the ramp and the wall walk stay open)
    b.box(20.9, 20.2, TH, TH + 0.55, 0.9, 0.2, stone);
    b.box(20.2, 22.7, TH, TH + 0.55, 0.2, 2.3, stone);
    b.box(20.9, 20.2, TH + 0.55, TH + 0.65, 0.96, 0.26, stoneL, DECO);
    b.box(20.2, 22.7, TH + 0.55, TH + 0.65, 0.26, 2.36, stoneL, DECO);
    // corner turret with a pointed roof in the side color
    b.cyl(27.2, 27.2, TH, 6.4, 0.75, 8, stoneL);
    b.cyl(27.2, 27.2, 6.4, 6.7, 1.15, 8, stoneD, DECO);
    b.cyl(27.2, 27.2, 6.7, 7.4, 1.05, 8, SIDE, DECO);
    b.cyl(27.2, 27.2, 7.4, 8.1, 0.7, 8, SIDE, DECO);
    b.cyl(27.2, 27.2, 8.1, 8.8, 0.35, 8, SIDE_DARK, DECO);
    b.cyl(27.2, 27.2, 8.8, 10.2, 0.05, 4, woodD, DECO);
    b.box(26.65, 27.2, 9.6, 10.15, 0.55, 0.03, SIDE, DECO);
  });
  // two towers carry turrets (opposite corners)
  b.pair(() => {
    b.turret(23.4, 23.4, TH, -Math.PI * 0.75);
    sandbags(b, 23.4, 23.4, TH);
  });
  b.pair(() => {
    crate(b, 24.5, 24.5, TH, 0.6, 0.3);
    crate(b, 23.3, 25.6, TH, 0.45, -0.2);
  }, 1);

  // ---- wall walks between the towers on two opposite sides (seeded) ----
  const wk = rnd() < 0.5 ? 0 : 1;
  b.pair(() => {
    b.box(0, 26.6, TH - 0.3, TH, 20, 1.4, wood);
    b.box(0, 25.24, TH - 0.34, TH + 0.04, 20, 0.08, woodD, DECO);
    for (let x = -16; x <= 16; x += 8) {
      b.cyl(x, 25.5, 0, TH - 0.3, 0.3, 6, woodD);
      b.box(x, 26.6, TH - 0.52, TH - 0.3, 0.2, 1.4, woodD, DECO);
    }
    for (const x of [-13.5, -4.5, 4.5, 13.5]) {
      b.box(x, 25.33, TH, TH + 0.9, 1.5, 0.12, woodD);
      b.box(x, 25.33, TH + 0.9, TH + 1.0, 1.6, 0.18, wood, DECO);
    }
    barrel(b, 11, 27, 0, SIDE_DARK);
    barrel(b, 12, 26.6, 0, '#8a5a2e');
    crate(b, -11, 26.8, 0, 0.6);
  }, wk);
  // market stalls on the other two sides
  b.pair(() => {
    for (const x of [-9, 9]) {
      for (const px of [-1.7, 1.7]) for (const pz of [-1, 1]) b.cyl(x + px, 24 + pz, 0, 2.5, 0.09, 6, woodD);
      b.box(x, 23.1, 0, 1.0, 1.7, 0.35, wood);
      b.box(x, 23.1, 1.0, 1.1, 1.85, 0.45, woodD, DECO);
      for (let i = 0; i < 6; i++) {
        b.box(x - 1.625 + i * 0.65, 24, 2.5, 2.68, 0.325, 1.35, i % 2 ? '#f6efe0' : (x < 0 ? '#e2555a' : '#4b92d8'), DECO);
        b.box(x - 1.625 + i * 0.65, 22.62, 2.3, 2.5, 0.325, 0.03, i % 2 ? '#f6efe0' : (x < 0 ? '#e2555a' : '#4b92d8'), DECO);
      }
      for (const [px, c] of [[-1, '#e8663c'], [0, '#9bc53d'], [1, '#f2c14e']] as [number, string][]) b.box(x + px, 23.05, 1.1, 1.35, 0.35, 0.25, c, DECO);
    }
  }, wk + 1);

  // ---- per quarter: a house, low walls, pillar, hay, tree ----
  b.quad(() => {
    const wall = '#e6d5b0', beam = '#7c5634';
    // house 8 × 7 at (13.5, 13.5): doors towards the center and the outer side, windows elsewhere
    const seg = (x: number, z: number, hx: number, hz: number, y0 = 0, y1 = 2.9) => b.box(x, z, y0, y1, hx, hz, wall);
    seg(10.55, 10, 1.05, 0.18); seg(15.95, 10, 1.55, 0.18);
    seg(13, 10, 1.4, 0.18, 2.3, 2.9);
    seg(9.68, 11, 0.18, 0.82); seg(9.68, 15.75, 0.18, 1.25);
    seg(9.68, 13.16, 0.18, 1.34, 0, 1.0); seg(9.68, 13.16, 0.18, 1.34, 2.1, 2.9);
    seg(11.1, 17, 1.6, 0.18); seg(16.4, 17, 1.1, 0.18);
    seg(14, 17, 1.3, 0.18, 2.3, 2.9);
    seg(17.32, 11.3, 0.18, 1.3); seg(17.32, 15.9, 0.18, 1.1);
    seg(17.32, 13.7, 0.18, 1.1, 0, 1.0); seg(17.32, 13.7, 0.18, 1.1, 2.1, 2.9);
    for (const [x, z] of [[9.68, 10], [17.32, 10], [9.68, 17], [17.32, 17]]) b.box(x, z, 0, 2.95, 0.24, 0.24, beam);
    b.box(13.5, 9.8, 2.6, 2.95, 3.9, 0.04, beam, DECO);
    b.box(13.5, 17.2, 2.6, 2.95, 3.9, 0.04, beam, DECO);
    // flat roof with a ridge in the side color
    b.box(13.5, 13.5, 2.9, 3.14, 4.3, 3.9, SIDE_DARK);
    b.box(13.5, 13.5, 3.14, 3.42, 3.9, 3.2, SIDE, DECO);
    b.box(13.5, 13.5, 3.42, 3.7, 3.4, 2.2, SIDE, DECO);
    b.box(13.5, 13.5, 3.7, 3.96, 3.0, 1.1, SIDE, DECO);
    b.box(15.6, 15.6, 3.1, 4.7, 0.3, 0.3, '#8d7d60', DECO);
    // a table inside
    b.box(14.2, 14.2, 0, 0.9, 0.8, 0.55, woodD);

    // low walls (vault over them)
    b.box(6.5, 19, 0, 1.0, 2.2, 0.3, stone);
    b.box(19, 6.5, 0, 1.0, 0.3, 2.2, stone);
    b.box(6.5, 19, 1.0, 1.1, 2.3, 0.38, stoneL, DECO);
    b.box(19, 6.5, 1.0, 1.1, 0.38, 2.3, stoneL, DECO);
    // broken pillar + rubble
    b.cyl(15.5, 21.5, 0, 0.5, 1.0, 8, stoneD);
    b.cyl(15.5, 21.5, 0.5, 3.4, 0.6, 6, stoneL);
    b.box(16.9, 22.4, 0, 0.55, 0.55, 0.4, stone, { yaw: 0.7 });
    b.box(14.4, 22.9, 0, 0.3, 0.35, 0.3, stoneD, { yaw: -0.4 });
    // hay bales
    for (const [x, z, r] of [[7.6, 8.4, 0.8], [8.9, 7.4, 0.65]]) {
      b.cyl(x, z, 0, 1.3, r, 10, '#dfbb52');
      b.cyl(x, z, 0.35, 0.5, r + 0.02, 10, '#a98a33', DECO);
      b.cyl(x, z, 0.85, 1.0, r + 0.02, 10, '#a98a33', DECO);
    }
    // tree
    b.cyl(4.6, 21.6, 0, 2.4, 0.34, 6, '#6b4a2e');
    b.cyl(4.6, 21.6, 2.3, 3.4, 1.7, 7, '#4f9a4c', DECO);
    b.cyl(4.6, 21.6, 3.4, 4.3, 1.25, 7, '#5cab55', DECO);
    b.cyl(4.6, 21.6, 4.3, 5.0, 0.7, 7, '#6cbc60', DECO);
  });

  // ---- the keep: a pavilion on four pillars, ramps from two sides, turret on top ----
  b.quad(() => {
    b.box(5.2, 5.2, 0, KEEP - 0.4, 0.75, 0.75, '#bba782');
    b.box(5.2, 5.2, 0, 0.4, 0.9, 0.9, stoneD);
    b.box(5.2, 5.2, KEEP - 0.7, KEEP - 0.4, 0.95, 0.95, stoneL, DECO);
    // parapet corners
    b.box(4.1, 5.85, KEEP, KEEP + 0.5, 1.9, 0.15, stone);
    b.box(5.85, 3.85, KEEP, KEEP + 0.5, 0.15, 1.85, stone);
    b.box(4.1, 5.85, KEEP + 0.5, KEEP + 0.6, 2.0, 0.22, stoneL, DECO);
    b.box(5.85, 3.85, KEEP + 0.5, KEEP + 0.6, 0.22, 1.9, stoneL, DECO);
    // flag in the side color
    b.cyl(5.7, 5.7, KEEP, 6.9, 0.07, 6, woodD);
    b.box(4.95, 5.7, 6.0, 6.8, 0.72, 0.03, SIDE, DECO);
  });
  b.box(0, 0, KEEP - 0.4, KEEP, 6, 6, stone);
  b.box(0, 0, KEEP, KEEP + 0.012, 5.6, 5.6, stoneL, DECO);
  b.cyl(0, 0, 0, KEEP - 0.4, 1.2, 8, stoneD);
  b.cyl(0, 0, 0, 0.35, 1.7, 8, stone);
  b.pair(() => {
    b.ramp(15.5, 0, 0, 6, 0, KEEP, 3.0, '#c9b793');
    b.box(11, 0, 0, 0.5, 0.25, 1.3, stoneD, DECO);
    crate(b, 2.6, -3.2, 0, 0.65, 0.2);
    crate(b, -3.3, -0.4, 0, 0.5);
  });
  // a low plinth so the gun sees over the parapet
  b.cyl(0, 0, KEEP, KEEP + 0.35, 1.6, 8, stone);
  b.turret(0, 0, KEEP + 0.35, 0);
  sandbags(b, 0, 0, KEEP);

  // ---- seeded extra cover (all four quarters alike) ----
  const spots: [number, number][] = [[10.5, 4.5], [4.5, 10.5], [18.5, 18.5], [12, 20.8], [21.5, 3.5], [8, 14], [3.5, 16.5]];
  for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
  b.quad(() => {
    for (let i = 0; i < 3; i++) {
      const [x, z] = spots[i];
      if (i === 0) { crate(b, x, z, 0, 0.7, 0.4); crate(b, x + 0.1, z - 0.1, 1.4, 0.45, 0.9); }
      else if (i === 1) { barrel(b, x, z, 0, SIDE_DARK); barrel(b, x + 0.95, z + 0.3, 0, '#8a5a2e'); }
      else crate(b, x, z, 0, 0.6, -0.3);
    }
  });

  // spectator balcony
  b.box(0, -H - 8, 14, 14.6, 6, 2.2, '#c9c2b4', { tag: 'spectator' });

  // spawns: per quarter, the first ones spread out
  const out: Vec3[] = [];
  const kinds: [number, number, number][] = [[24, 4, 0], [14, 12.5, 0], [3, 24.5, 0], [21.5, 26, TH], [10.5, -2.9, 0]];
  const turns = [0, 2, 1, 3];
  for (let i = 0; i < kinds.length; i++) {
    for (const k of turns) {
      const [x, z, y] = kinds[(i + (k & 1)) % kinds.length];
      const [rx, rz] = rot(x, z, k);
      out.push(standing(rx, rz, y));
    }
  }
  return {
    objects: b.objects, turrets: b.turrets, spawns: out, merge: true,
    spectator: { x: ARENA_ORIGIN.x, y: DM_FLOOR + 16, z: ARENA_ORIGIN.z - H - 8 }, killY: ARENA_ORIGIN.y - 12,
  };
}

// ------------------------------------------------------------------------------------ Containerhafen

/** shipping container, 6.2 × 2.5 × 2.6 m, long side along `axis`; corrugation, frame and doors are deco */
function container(b: Builder, x: number, z: number, y: number, axis: 'x' | 'z', color: [string, string], trim: [string, string]) {
  const L = 3.1, W = 1.25, h = 2.6;
  const at = (l: number, w: number): [number, number] => (axis === 'x' ? [x + l, z + w] : [x + w, z + l]);
  const half = (l: number, w: number): [number, number] => (axis === 'x' ? [l, w] : [w, l]);
  const part = (l: number, w: number, y0: number, y1: number, hl: number, hw: number, c: string | string[], extra: Extra = DECO) => {
    const [px, pz] = at(l, w), [hx, hz] = half(hl, hw);
    b.box(px, pz, y0, y1, hx, hz, c, extra);
  };
  part(0, 0, y, y + h, L, W, color, {});
  for (let l = -2.4; l <= 2.41; l += 0.6) for (const s of [-1, 1]) part(l, s * (W + 0.012), y + 0.2, y + h - 0.2, 0.13, 0.016, trim);
  for (const s of [-1, 1]) {
    part(0, s * W, y, y + 0.16, L + 0.03, 0.04, trim);
    part(0, s * W, y + h - 0.14, y + h + 0.02, L + 0.03, 0.04, trim);
    for (const e of [-1, 1]) part(e * L, s * W, y, y + h + 0.02, 0.07, 0.07, trim);
    part(L + 0.012, s * 0.55, y + 0.25, y + h - 0.25, 0.016, 0.04, '#d5d8dc');
  }
  part(L + 0.006, 0, y + 0.14, y + h - 0.14, 0.008, 0.025, trim);
  part(0, 0, y + h, y + h + 0.012, L - 0.3, W - 0.25, trim);
}

export function buildHafen(rnd: () => number): ArenaDef {
  const b = new Builder();
  const HX = 34, HZ = 23, ROOF = 3.8, DECK = 4.2;
  const steel = '#f0b232', steelD = '#c4861d', dark = '#3c424b', concrete = '#aeb1b3', wood = '#b98a56';
  const C = {
    red: ['#d5524a', '#a93a35'], blue: ['#3f7fc4', '#2d5f97'], green: ['#4f9e68', '#387549'],
    orange: ['#e78f3a', '#b96a22'], teal: ['#2fa7a3', '#217c79'], violet: ['#8a6cc2', '#665096'], cream: ['#ded7c4', '#aca38e'],
  } as const;
  const col = (a: keyof typeof C, c: keyof typeof C): [[string, string], [string, string]] => [[C[a][0], C[c][0]], [C[a][1], C[c][1]]];

  // ---- quay, water, markings ----
  b.box(0, 0, -0.8, 0, HX, HZ, concrete, { tag: 'map:hafen' });
  b.box(0, 0, -2.6, -0.8, HX - 0.4, HZ - 0.4, '#777c84', DECO);
  b.box(0, 0, -3.4, -2.9, HX + 12, HZ + 20, '#3a8fd0', DECO);
  b.box(0, 0, -2.9, -2.88, HX + 2, HZ + 2, '#5aaae0', DECO);
  b.pair(() => {
    for (let x = -30; x <= 30; x += 7.5) for (let z = 4; z <= 20; z += 8) b.box(x, z, 0, 0.008, 3.6, 3.85, '#a3a7aa', DECO);
    b.box(0, 9.8, 0, 0.014, 23, 0.14, '#f2c94c', DECO);
    for (let x = -21; x <= 21; x += 3) b.box(x, 15, 0, 0.014, 0.8, 0.1, '#eef0f2', DECO);
    b.box(13, 0, 0, 0.014, 0.14, 9.8, '#f2c94c', DECO);
    b.box(-6.5, 0, 0, 0.015, 2.6, 2.6, '#969a9e', DECO);
    b.box(-6.5, 0, 0.015, 0.018, 2.2, 0.1, '#f2c94c', { collide: false, yaw: Math.PI / 4 });
    b.box(-6.5, 0, 0.015, 0.018, 2.2, 0.1, '#f2c94c', { collide: false, yaw: -Math.PI / 4 });
  });
  // quay edge with hazard stripes and a railing
  b.pair(() => {
    for (let x = -HX + 1; x < HX; x += 2) b.box(x, HZ - 0.15, 0, 0.14, 1, 0.15, (x + HX) % 4 < 2 ? '#f2c94c' : dark);
    for (let z = -HZ + 1.5; z < HZ; z += 2) b.box(HX - 0.15, z, 0, 0.14, 0.15, 1, (z + HZ) % 4 < 2 ? '#f2c94c' : dark);
    for (let x = -HX + 2; x <= HX - 2; x += 4) b.cyl(x, HZ + 0.1, 0, 1.1, 0.09, 6, dark, DECO);
    for (let z = -HZ + 3; z <= HZ - 3; z += 4) b.cyl(HX + 0.1, z, 0, 1.1, 0.09, 6, dark, DECO);
    for (const y of [0.6, 1.05]) {
      b.box(0, HZ + 0.1, y, y + 0.08, HX, 0.05, '#d5524a', DECO);
      b.box(HX + 0.1, 0, y, y + 0.08, 0.05, HZ, '#d5524a', DECO);
    }
  });
  barrier(b, HX, HZ);

  // ---- warehouses west (blue roof) and east (red roof) ----
  b.pair(() => {
    const wall = '#d9d3c5', frame = ['#35618f', '#9d423c'], roof = ['#4a82bd', '#c9584d'], trim = ['#2f5580', '#8c3833'];
    // back wall, front with two doors, side walls with windows
    b.box(-33.8, 0, 0, ROOF - 0.3, 0.2, 10, wall);
    for (const [z, hz] of [[-8.6, 1.6], [0, 3.0], [8.6, 1.6]]) b.box(-24.2, z, 0, ROOF - 0.3, 0.25, hz, wall);
    for (const z of [-5, 5]) {
      b.box(-24.2, z, 2.8, ROOF - 0.3, 0.25, 2.0, frame);
      for (const dz of [-2.05, 2.05]) b.box(-24.2, z + dz, 0, 2.8, 0.34, 0.14, frame);
    }
    for (const z of [-10, 10]) {
      b.box(-31.9, z, 0, ROOF - 0.3, 2.1, 0.22, wall);
      b.box(-25.9, z, 0, ROOF - 0.3, 1.7, 0.22, wall);
      b.box(-28.7, z, 0, 1.1, 1.1, 0.22, wall);
      b.box(-28.7, z, 2.2, ROOF - 0.3, 1.1, 0.22, wall);
    }
    b.box(-24.2, 0, 1.3, 2.3, 0.28, 1.6, '#9fd0ea', DECO);
    for (let z = -9.6; z <= 9.7; z += 1.2) b.box(-23.93, z, ROOF - 0.95, ROOF - 0.35, 0.03, 0.18, '#bdb7a8', DECO);
    for (const z of [-3.5, 3.5]) b.cyl(-29, z, 0, ROOF - 0.3, 0.25, 6, dark);
    // roof + parapet (gap where the ramp arrives)
    b.box(-28.9, 0, ROOF - 0.3, ROOF, 5.2, 10.3, roof);
    b.box(-23.75, 0, ROOF - 0.34, ROOF + 0.02, 0.1, 10.34, trim, DECO);
    for (const z of [-7.6, 0, 7.6]) b.box(-23.9, z, ROOF, ROOF + 0.5, 0.18, 2.1, trim);
    b.box(-28.9, -10.12, ROOF, ROOF + 0.85, 5.2, 0.18, trim);
    b.box(-31.4, 10.12, ROOF, ROOF + 0.85, 2.7, 0.18, trim);
    for (let x = -32.5; x <= -25; x += 2.5) b.box(x, 0, ROOF, ROOF + 0.015, 0.07, 9.9, trim, DECO);
    // roof units as cover
    b.box(-31.8, 6.4, ROOF, ROOF + 1.2, 1.0, 1.0, '#c4c8cc');
    b.cyl(-31.8, 6.4, ROOF + 1.2, ROOF + 1.3, 0.7, 8, dark, DECO);
    b.box(-32.2, -7.4, ROOF, ROOF + 0.9, 0.9, 1.4, '#c4c8cc');
    // ramp up along the side wall, landing at the roof
    b.ramp(-13.5, 11.7, 0, -24, 11.7, ROOF, 2.6, '#8d939b');
    b.box(-25.6, 11.6, ROOF - 0.3, ROOF, 1.7, 1.45, '#8d939b');
    b.cyl(-25.6, 12.6, 0, ROOF - 0.3, 0.22, 6, dark);
    b.box(-25.6, 13.1, ROOF, ROOF + 0.85, 1.7, 0.1, steelD);
    // inside: pallet stacks and shelves
    crate(b, -30.5, 0, 0, 0.75, 0.2);
    crate(b, -30.4, 0.1, 1.5, 0.5, 0.7);
    crate(b, -27, -7, 0, 0.65);
    b.box(-32.9, -5.5, 0, 2.4, 0.5, 2.6, '#8d939b');
    for (const y of [0.8, 1.6]) b.box(-32.3, -5.5, y, y + 0.08, 0.14, 2.55, steelD, DECO);
    crate(b, -30, 7.5, 0, 0.55, -0.3);

    // turret on the roof
    b.turret(-26.6, -2.6, ROOF, Math.PI / 2);
    sandbags(b, -26.6, -2.6, ROOF);
  });

  // ---- crane deck in the middle: two ramps, turret on top ----
  for (const [x, z] of [[-3.6, -3.6], [3.6, -3.6], [-3.6, 3.6], [3.6, 3.6]]) {
    b.box(x, z, 0, DECK - 0.4, 0.36, 0.36, steel);
    b.box(x, z, 0, 0.35, 0.6, 0.6, dark);
    b.box(x, z, DECK, 11, 0.2, 0.2, steel);
  }
  b.box(0, 0, DECK - 0.4, DECK, 4.2, 4.2, '#8d939b');
  b.box(0, 0, DECK, DECK + 0.012, 3.8, 3.8, '#a5abb3', DECO);
  b.pair(() => {
    b.box(0, 4.22, DECK - 0.45, DECK + 0.03, 4.24, 0.06, steel, DECO);
    b.box(4.22, 0, DECK - 0.45, DECK + 0.03, 0.06, 4.24, steel, DECO);
    b.box(4.05, 0, DECK, DECK + 0.45, 0.12, 1.9, steelD);
    b.box(4.05, 0, DECK + 0.45, DECK + 0.55, 0.18, 2.0, steel, DECO);
    b.box(2.1, 4.05, DECK, DECK + 0.45, 1.95, 0.12, steelD);
    b.box(2.1, 4.05, DECK + 0.45, DECK + 0.55, 2.0, 0.18, steel, DECO);
    b.ramp(-2.2, 15.2, 0, -2.2, 4.2, DECK, 2.6, '#8d939b');
    b.cyl(-2.2, 8, 0, 2.3, 0.18, 6, dark);
    // braces between the legs
    b.box(3.6, 0, DECK - 1.0, DECK - 0.7, 0.1, 3.4, steelD, DECO);
    b.box(0, 3.6, DECK - 1.0, DECK - 0.7, 3.4, 0.1, steelD, DECO);
    // gantry high above
    b.box(0, 3.8, 10.6, 11.2, 16, 0.3, steel, DECO);
    for (let x = -14; x <= 14; x += 2) b.box(x, 3.8, 11.2, 11.9, 0.08, 0.08, steelD, DECO);
    b.box(0, 3.8, 11.9, 12.05, 15, 0.1, steel, DECO);
    crate(b, 1.6, -1.7, 0, 0.7, 0.3);
    crate(b, -1.9, 0.4, 0, 0.55);
  });
  b.box(0, 0, 10.8, 11.1, 0.25, 3.8, steelD, DECO);
  // trolley and hook hanging from the gantry
  b.box(-11, 3.8, 9.9, 10.6, 0.8, 0.6, dark, DECO);
  b.box(-11, 3.8, 7.4, 9.9, 0.03, 0.03, dark, DECO);
  b.box(-11, 3.8, 6.9, 7.4, 0.3, 0.3, steelD, DECO);
  b.cyl(0, 0, DECK, DECK + 0.35, 1.6, 8, dark);
  b.turret(0, 0, DECK + 0.35, 0);
  sandbags(b, 0, 0, DECK);

  // ---- container yard (point mirrored, other colors on the far half) ----
  b.pair(() => {
    let c = col('red', 'orange');
    container(b, -17, -17, 0, 'x', c[0], c[1]);
    c = col('cream', 'green');
    container(b, -16.6, -17.1, 2.6, 'x', c[0], c[1]);
    c = col('teal', 'violet');
    container(b, -11, -12, 0, 'z', c[0], c[1]);
    c = col('blue', 'red');
    container(b, -18.5, -1.4, 0, 'z', c[0], c[1]);
    c = col('green', 'blue');
    container(b, -13, 8, 0, 'x', c[0], c[1]);
    b.ramp(-4.8, 8, 0, -9.9, 8, 2.6, 2.4, wood);
    c = col('orange', 'teal');
    container(b, -8.2, 18, 0, 'x', c[0], c[1]);
    crate(b, -4.2, 18, 0, 0.7);
    c = col('violet', 'cream');
    container(b, -18, 18.6, 0, 'x', c[0], c[1]);
    c = col('red', 'blue');
    container(b, -17.6, 18.5, 2.6, 'x', c[0], c[1]);
    c = col('cream', 'orange');
    container(b, -3.5, -19.8, 0, 'z', c[0], c[1]);
    c = col('teal', 'green');
    container(b, -7.8, -4.2, 0, 'z', c[0], c[1]);
    // forklift
    b.box(-20.5, -10, 0.25, 1.2, 1.0, 0.75, steel);
    b.box(-21.2, -10, 1.2, 1.5, 0.3, 0.75, dark);
    for (const dz of [-0.7, 0.7]) {
      b.box(-20.7, -10 + dz, 1.2, 2.4, 0.06, 0.06, dark, DECO);
      b.box(-19.35, -10 + dz * 0.75, 0, 2.6, 0.08, 0.08, dark);
      for (const dx of [-0.6, 0.55]) b.box(-20.5 + dx, -10 + dz * 1.1, 0, 0.55, 0.3, 0.14, '#22252a', DECO);
      b.box(-18.85, -10 + dz * 0.45, 0.06, 0.14, 0.55, 0.09, dark, DECO);
    }
    b.box(-20.4, -10, 2.4, 2.5, 0.75, 0.8, steel, DECO);
    // barrels, pallets, a waist-high concrete barrier
    barrel(b, -14.6, -3.4, 0, ['#d5524a', '#3f7fc4']);
    barrel(b, -13.7, -2.7, 0, ['#e78f3a', '#4f9e68']);
    barrel(b, -12.5, 18.3, 0, ['#3f7fc4', '#d5524a']);
    barrel(b, -22, 4.5, 0, ['#4f9e68', '#e78f3a']);
    b.box(-13.5, 2, 0, 1.05, 0.35, 2.0, '#cfd2d4');
    b.box(-13.5, 2, 1.05, 1.12, 0.37, 2.02, steel, DECO);
    b.box(-7, -12.5, 0, 1.05, 2.0, 0.35, '#cfd2d4');
    b.box(-7, -12.5, 1.05, 1.12, 2.02, 0.37, steel, DECO);
    for (let i = 0; i < 3; i++) b.box(-27, -17 + i * 0.05, i * 0.3, i * 0.3 + 0.26, 0.9, 0.9, i % 2 ? '#a8793f' : wood);
    crate(b, -28.6, 18.5, 0, 0.8, 0.4);
    crate(b, -27.2, 19.3, 0, 0.55, -0.2);
    for (let z = -20; z <= 20; z += 8) b.cyl(-23.4, z + (Math.abs(z) < 12 ? 2 : 0), 0, 0.7, 0.2, 6, dark);
  });

  // seeded extra cover
  const spots: [number, number][] = [[-22, -13], [-9, -20], [-20, 6], [-12, 14], [-5.5, 12], [-15, -7.5], [-2.5, -11]];
  for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
  b.pair(() => {
    crate(b, spots[0][0], spots[0][1], 0, 0.7, 0.35);
    crate(b, spots[0][0] + 0.1, spots[0][1], 1.4, 0.45, 0.8);
    crate(b, spots[1][0], spots[1][1], 0, 0.6, -0.25);
    barrel(b, spots[2][0], spots[2][1], 0, ['#d5524a', '#3f7fc4']);
    barrel(b, spots[2][0] + 0.9, spots[2][1] + 0.4, 0, '#e78f3a');
  });

  // ---- landmarks outside the quay: a freighter in the north, a lighthouse in the south ----
  const Z = HZ + 9;
  b.box(-2, Z, -3, 1.2, 15, 3.6, '#2f3742', DECO);
  b.box(-2, Z, 1.2, 2.2, 15.2, 3.8, '#b8433c', DECO);
  b.box(13, Z, -3, 1.2, 2.55, 2.55, '#2f3742', { collide: false, yaw: Math.PI / 4 });
  b.box(13, Z, 1.2, 2.2, 2.7, 2.7, '#b8433c', { collide: false, yaw: Math.PI / 4 });
  b.box(-11, Z, 2.2, 5.6, 3.6, 2.8, '#f0ede6', DECO);
  b.box(-11, Z, 5.6, 7.4, 2.8, 2.4, '#f0ede6', DECO);
  b.box(-11, Z - 0.05, 6.2, 6.9, 2.85, 2.41, '#3a5f86', DECO);
  for (let x = -13.5; x <= -8.5; x += 1.25) b.box(x, Z - 2.8, 3.6, 4.4, 0.35, 0.04, '#3a5f86', DECO);
  b.cyl(-12, Z, 7.4, 10, 0.9, 8, '#d5524a', DECO);
  b.cyl(-12, Z, 10, 10.6, 0.95, 8, '#2f3742', DECO);
  b.cyl(6, Z, 2.2, 10, 0.18, 6, '#f0ede6', DECO);
  b.box(6, Z, 8, 8.15, 2.2, 0.1, '#f0ede6', DECO);
  for (const [i, c] of (['#3f7fc4', '#e78f3a', '#4f9e68'] as const).entries()) b.box(-3 + i * 4.2, Z, 2.2, 4.4, 1.9, 1.5, c, DECO);
  const lz = -HZ - 10;
  b.cyl(-14, lz, -3.4, -0.6, 4.6, 7, '#8a8f96', DECO);
  b.cyl(-14, lz, -0.6, 0.2, 3.4, 7, '#a3a8ae', DECO);
  for (let i = 0; i < 5; i++) b.cyl(-14, lz, 0.2 + i * 2, 2.2 + i * 2, 2.0 - i * 0.2, 10, i % 2 ? '#d5524a' : '#f4f1ea', DECO);
  b.cyl(-14, lz, 10.2, 10.5, 1.6, 10, '#2f3742', DECO);
  b.cyl(-14, lz, 10.5, 11.7, 0.75, 8, '#ffe08a', DECO);
  b.cyl(-14, lz, 11.7, 12.5, 1.15, 8, '#d5524a', DECO);
  b.cyl(-14, lz, 12.5, 13.1, 0.5, 8, '#d5524a', DECO);

  // spectator balcony
  b.box(0, -HZ - 8, 14, 14.6, 6, 2.2, '#c9c2b4', { tag: 'spectator' });

  // spawns (west half, mirrored): the first ones spread out
  const west: [number, number, number][] = [
    [-30, 6, 0], [-22, -20, 0], [-22, 20, 0], [-27, -5, 0], [-16, 3.5, 0], [-9, 13.5, 0], [-6, -15, 0], [-31, -3.5, ROOF],
  ];
  const out: Vec3[] = [];
  for (let i = 0; i < west.length; i++) {
    const [x, z, y] = west[i];
    out.push(standing(x, z, y));
    const [mx, mz, my] = west[(i + 1) % west.length];
    out.push(standing(-mx, -mz, my));
  }
  return {
    objects: b.objects, turrets: b.turrets, spawns: out, merge: true,
    spectator: { x: ARENA_ORIGIN.x, y: DM_FLOOR + 16, z: ARENA_ORIGIN.z - HZ - 8 }, killY: ARENA_ORIGIN.y - 12,
  };
}
