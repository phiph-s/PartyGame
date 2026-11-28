import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Schießbude: players stand on a fairground shooting stand (looking along +Z) and shoot
 * pop-up targets that rise behind four rows of colourful boards.
 */

export const GALLERY = {
  /** front edge of the stand (players can't go further) */
  standFront: 2.4,
  standHalfWidth: 9,
  /** z of the target rows (near -> far) */
  rowZ: [15, 20, 25, 30] as readonly number[],
  /** top of the board in front of each row (targets rise above it) */
  rowTop: [71.2, 72.2, 73.2, 74.2] as readonly number[],
  /** targets stand this far above their board top when fully up (disc center) */
  riseHeight: 1.2,
  /** x range of targets */
  halfField: 11,
  fireCooldown: 0.25,
  /** seconds until a fresh target counts (it is still rising) */
  riseTime: 0.12,
  points: [1, 3, -2] as readonly number[],
  /** disc radius per kind (normal, gold, red) in the nearest row; farther rows get bigger discs */
  radius: [0.75, 0.45, 0.75] as readonly number[],
} as const;

/** target kinds */
export const KIND_NORMAL = 0, KIND_GOLD = 1, KIND_RED = 2;

/**
 * A pop-up target as sent to clients (compact array):
 * [id, kind, row, x0, amp, freq, phase, t0, t1]
 */
export type TargetWire = [number, number, number, number, number, number, number, number, number];

/** Disc center x at play time t (deterministic from the spawn data). */
export function targetX(w: TargetWire, t: number): number {
  const amp = w[4];
  if (amp === 0) return ARENA_ORIGIN.x + w[3];
  return ARENA_ORIGIN.x + w[3] + amp * Math.sin(w[5] * (t - w[7]) + w[6]);
}
/** disc radius of a target kind in a row (farther rows are a bit bigger so they stay readable) */
export function targetRadius(kind: number, row: number): number { return GALLERY.radius[kind] * (1 + row * 0.14); }
export function targetY(row: number): number { return GALLERY.rowTop[row] + GALLERY.riseHeight; }
export function targetZ(row: number): number { return ARENA_ORIGIN.z + GALLERY.rowZ[row]; }

const STRIPES = ['#ff5a5f', '#fff4e0'];
const BOARD_COLORS = ['#7fd1ff', '#9be27a', '#ffd36e', '#ff9f80'];
const DECO = ['#ff5a5f', '#7fd1ff', '#ffd36e', '#9be27a', '#c58cff', '#ff9f80'];

export const gallery: MinigameDef = {
  info: {
    id: 'gallery',
    name: 'Schießbude',
    icon: '🎯',
    description: 'Schieß auf die Scheiben! Blau = 1 Punkt, kleine goldene = 3 Punkte, rote mit Kreuz = −2. Wer zuerst trifft, bekommt sie.',
    controls: 'Maus zielen · Linksklick schießen',
    duration: 45,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const G = GALLERY;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };

    // --- the stand: wooden floor, counter, posts and a striped awning ---
    add({ kind: 'box', x: ox, y: oy, z: oz, hx: G.standHalfWidth + 0.6, hy: 0.4, hz: 3.2, color: '#c99a6b', tag: 'floor' });
    add({ kind: 'box', x: ox, y: oy - 0.9, z: oz, hx: G.standHalfWidth + 0.4, hy: 0.5, hz: 3, color: '#a8784f', collide: false });
    // counter in front (colourful panels)
    for (let i = 0; i < 6; i++) {
      const w = (G.standHalfWidth * 2 + 1) / 6;
      add({ kind: 'box', x: ox - G.standHalfWidth - 0.5 + w * (i + 0.5), y: oy + 0.75, z: oz + G.standFront + 0.35, hx: w / 2 - 0.02, hy: 0.35, hz: 0.3, color: i % 2 ? '#ffd36e' : '#ff5a5f' });
    }
    add({ kind: 'box', x: ox, y: oy + 1.14, z: oz + G.standFront + 0.35, hx: G.standHalfWidth + 0.6, hy: 0.06, hz: 0.42, color: '#8a5a3a' });
    // posts
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      add({ kind: 'cyl', x: ox + sx * (G.standHalfWidth + 0.3), y: oy + 2.4, z: oz + sz * 2.9, hx: 0.18, hy: 2.0, hz: 0, tess: 6, color: '#fff4e0', collide: false });
    }
    // awning stripes (slanted look via steps)
    const nStripes = 10;
    for (let i = 0; i < nStripes; i++) {
      const w = (G.standHalfWidth * 2 + 1.6) / nStripes;
      add({ kind: 'box', x: ox - G.standHalfWidth - 0.8 + w * (i + 0.5), y: oy + 4.6, z: oz + 0.4, hx: w / 2, hy: 0.12, hz: 3.6, color: STRIPES[i % 2], collide: false });
      // scalloped valance in front
      add({ kind: 'box', x: ox - G.standHalfWidth - 0.8 + w * (i + 0.5), y: oy + 4.25, z: oz + 4.0, hx: w / 2, hy: 0.3, hz: 0.05, color: STRIPES[(i + 1) % 2], collide: false });
    }
    // sign plank on the awning
    add({ kind: 'box', x: ox, y: oy + 5.2, z: oz + 3.6, hx: 3.2, hy: 0.45, hz: 0.1, color: '#ffd36e', collide: false });

    // --- invisible walls keep everybody on the stand ---
    const wallH = 4;
    add({ kind: 'box', x: ox, y: oy + wallH, z: oz + G.standFront + 0.05, hx: G.standHalfWidth + 1, hy: wallH, hz: 0.05, color: '#ffffff', visible: false });
    add({ kind: 'box', x: ox, y: oy + wallH, z: oz - 3.0, hx: G.standHalfWidth + 1, hy: wallH, hz: 0.1, color: '#ffffff', visible: false });
    for (const s of [-1, 1]) add({ kind: 'box', x: ox + s * (G.standHalfWidth + 0.2), y: oy + wallH, z: oz, hx: 0.1, hy: wallH, hz: 3.2, color: '#ffffff', visible: false });
    add({ kind: 'box', x: ox, y: oy + 4.4, z: oz, hx: G.standHalfWidth + 1, hy: 0.1, hz: 3.2, color: '#ffffff', visible: false });

    // --- target field: grass, rows of boards, a big backdrop ---
    add({ kind: 'box', x: ox, y: oy - 0.6, z: oz + 22, hx: 16, hy: 0.4, hz: 13, color: '#8fd16a', collide: false });
    G.rowZ.forEach((z, r) => {
      const top = G.rowTop[r];
      const hy = (top - (oy - 0.2)) / 2;
      // board made of slats with alternating colours
      const n = 8;
      for (let i = 0; i < n; i++) {
        const w = (G.halfField * 2 + 4) / n;
        add({ kind: 'box', x: ox - G.halfField - 2 + w * (i + 0.5), y: top - hy, z: oz + z - 0.6, hx: w / 2 - 0.03, hy, hz: 0.25, color: i % 2 ? BOARD_COLORS[r] : '#fff4e0', collide: false });
      }
      // trim on top
      add({ kind: 'box', x: ox, y: top + 0.05, z: oz + z - 0.6, hx: G.halfField + 2.1, hy: 0.08, hz: 0.32, color: '#8a5a3a', collide: false });
    });
    // backdrop wall
    add({ kind: 'box', x: ox, y: oy + 5.5, z: oz + 34, hx: 16, hy: 6.5, hz: 0.4, color: '#8fa8ff', collide: false });
    add({ kind: 'box', x: ox, y: oy + 12.2, z: oz + 34, hx: 16.4, hy: 0.3, hz: 0.6, color: '#ffd36e', collide: false });
    // seeded decorations on the backdrop: little hexagon "lights" and balloons
    for (let i = 0; i < 18; i++) {
      add({ kind: 'cyl', x: ox - 15 + i * (30 / 17), y: oy + 12.8, z: oz + 33.8, hx: 0.35, hy: 0.35, hz: 0, tess: 6, color: DECO[i % DECO.length], collide: false });
    }
    for (let i = 0; i < 9; i++) {
      const x = ox - 14 + rnd() * 28, y = oy + 7.5 + rnd() * 3.5;
      add({ kind: 'cyl', x, y, z: oz + 33.4, hx: 0.5 + rnd() * 0.4, hy: 0.1, hz: 0, tess: 8, color: DECO[Math.floor(rnd() * DECO.length)], collide: false });
    }
    // flag poles framing the field (thin, so they don't shade the targets)
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
      const z = oz + 12 + i * 7;
      add({ kind: 'cyl', x: ox + s * 15.5, y: oy + 3.5, z, hx: 0.15, hy: 4.5, hz: 0, tess: 6, color: '#fff4e0', collide: false });
      add({ kind: 'box', x: ox + s * 15.5 - s * 0.7, y: oy + 7.4, z, hx: 0.65, hy: 0.4, hz: 0.04, color: DECO[(i * 2 + (s > 0 ? 1 : 0)) % DECO.length], collide: false });
    }
    // --- spectator balcony behind and above the stand ---
    add({ kind: 'box', x: ox, y: oy + 6.5, z: oz - 7, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });

    // spawns: centre-out along the stand so few players stand in the middle
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const k = Math.floor(i / 2) * 2 + 1;
      spawns.push({ x: ox + (i % 2 ? k : -k), y: oy + 1.5, z: oz + 0.2 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 8, z: oz - 7 }, killY: oy - 10, spawnYaw: 0 };
  },
};
