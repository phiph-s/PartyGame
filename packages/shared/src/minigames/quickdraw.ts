import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Reaktionsduell: everyone on their own pedestal around a signal tower. When the tower
 * turns green ("JETZT!") the fastest clicks score. Clicking early is a false start.
 */

export const QUICKDRAW = {
  rounds: 6,
  /** random wait before the signal */
  waitMin: 2,
  waitMax: 6,
  /** how long clicks count after the signal */
  goWindow: 2,
  /** result display after a round */
  resultTime: 2.2,
  /** short breather before the next round's "Warten…" */
  pauseTime: 1.0,
  /** fake-out flash duration */
  fakeTime: 0.45,
  points: [3, 2, 1] as readonly number[],
  falseStart: -1,
  pedestalRadius: 10.5,
  /** lamp centre height above the origin */
  lampY: 1.4,
} as const;

export type QdPhase = 'pause' | 'wait' | 'go' | 'res';
/** public state: round, total, phase, fake colour ('' | 'y' | 'r'), false starters, clicks [id, ms, place] */
export interface QdState { r: number; n: number; ph: QdPhase; fk: '' | 'y' | 'r'; fs: number[]; cl: [number, number, number][] }

/** spawn slot order: spread players evenly around the ring even when there are only a few */
const SLOT_ORDER = [0, 4, 2, 6, 1, 5, 3, 7];
const PED_COLORS = ['#ff9f80', '#7fd1ff', '#9be27a', '#ffd36e', '#c58cff', '#ff7fb6', '#6fe0c8', '#ffb35c'];

/** angle of pedestal for spawn index i */
export function pedestalAngle(i: number): number { return (SLOT_ORDER[i % 8] / 8) * Math.PI * 2; }

export const quickdraw: MinigameDef = {
  info: {
    id: 'quickdraw',
    name: 'Reaktionsduell',
    icon: '⚡',
    description: 'Wenn der Turm grün wird: sofort klicken! Die Schnellsten bekommen 3/2/1 Punkte. Wer zu früh klickt (auch bei Gelb oder Rot), kassiert −1.',
    controls: 'Linksklick, sobald JETZT! erscheint',
    duration: 70,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const Q = QUICKDRAW;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };

    // plaza far below the pedestals (decor)
    add({ kind: 'cyl', x: ox, y: oy - 3.2, z: oz, hx: 15, hy: 0.3, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4', collide: false });
    add({ kind: 'cyl', x: ox, y: oy - 2.85, z: oz, hx: 12.6, hy: 0.08, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#9be27a', collide: false });
    add({ kind: 'cyl', x: ox, y: oy - 2.8, z: oz, hx: 5, hy: 0.08, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#fff4e0', collide: false });

    // signal tower: stepped base, column, lamp ring, cap (the glowing lamp itself is built by the client)
    add({ kind: 'cyl', x: ox, y: oy - 2.3, z: oz, hx: 2.4, hy: 0.6, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#5b6cd6' });
    add({ kind: 'cyl', x: ox, y: oy - 1.4, z: oz, hx: 1.7, hy: 0.3, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#7f8cff' });
    add({ kind: 'cyl', x: ox, y: oy - 0.6, z: oz, hx: 0.75, hy: 0.5, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#fff4e0' });
    add({ kind: 'cyl', x: ox, y: oy + Q.lampY - 1.55, z: oz, hx: 2.2, hy: 0.18, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#5b6cd6' });
    add({ kind: 'cyl', x: ox, y: oy + Q.lampY + 1.55, z: oz, hx: 2.2, hy: 0.18, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#5b6cd6' });
    add({ kind: 'cyl', x: ox, y: oy + Q.lampY + 2.1, z: oz, hx: 1.2, hy: 0.4, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#ffd36e' });
    add({ kind: 'cyl', x: ox, y: oy + Q.lampY + 2.8, z: oz, hx: 0.15, hy: 0.5, hz: 0, tess: 6, color: '#fff4e0' });
    // stripes on the column
    add({ kind: 'cyl', x: ox, y: oy - 0.65, z: oz, hx: 0.82, hy: 0.2, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#ff5a5f', collide: false });

    // pedestals with invisible cages
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = pedestalAngle(i);
      const sx = Math.sin(a), sz = Math.cos(a);
      const px = ox + sx * Q.pedestalRadius, pz = oz + sz * Q.pedestalRadius;
      add({ kind: 'cyl', x: px, y: oy - 1.3, z: pz, hx: 1.2, hy: 1.7, hz: 0, tess: 6, yaw: a, color: PED_COLORS[SLOT_ORDER[i]], tag: 'ped:' + i });
      add({ kind: 'cyl', x: px, y: oy - 3.0, z: pz, hx: 1.5, hy: 0.25, hz: 0, tess: 6, yaw: a, color: '#fff4e0', collide: false });
      // cage: four walls around the pedestal top + a lid
      const h = 1.6, d = 1.15;
      for (let k = 0; k < 4; k++) {
        const b = a + (k * Math.PI) / 2;
        add({ kind: 'box', x: px + Math.sin(b) * d, y: oy + 0.4 + h, z: pz + Math.cos(b) * d, hx: d, hy: h, hz: 0.08, yaw: b, color: '#ffffff', visible: false });
      }
      add({ kind: 'box', x: px, y: oy + 0.4 + h * 2, z: pz, hx: d, hy: 0.08, hz: d, yaw: a, color: '#ffffff', visible: false });
      spawns.push({ x: px, y: oy + 1.5, z: pz });
    }
    // bunting poles between pedestals
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) / 8) * Math.PI * 2;
      const r = Q.pedestalRadius + 0.6;
      add({ kind: 'cyl', x: ox + Math.sin(a) * r, y: oy - 0.6, z: oz + Math.cos(a) * r, hx: 0.12, hy: 2.4, hz: 0, tess: 6, color: '#fff4e0', collide: false });
      add({ kind: 'cyl', x: ox + Math.sin(a) * r, y: oy + 1.9, z: oz + Math.cos(a) * r, hx: 0.28, hy: 0.2, hz: 0, tess: 6, color: PED_COLORS[Math.floor(rnd() * PED_COLORS.length)], collide: false });
    }
    // spectator balcony
    add({ kind: 'box', x: ox, y: oy + 4, z: oz - 17, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });

    return { objects, spawns, spectator: { x: ox, y: oy + 5.5, z: oz - 17 }, killY: oy - 10 };
  },
};
