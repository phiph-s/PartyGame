import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Schneeballschlacht: a round snowy arena with forts, walls and igloos as cover. Players carry
 * up to 3 snowballs (refill at the snow piles, or slowly over time) and score a point per hit.
 * Snowballs are simulated ballistically on the server; clients get the start parameters of every
 * throw and compute the same arc (`snowPos`).
 */

export const SNOW = {
  /** floor radius (octagon) */
  radius: 17,
  /** top of the floor */
  floorTop: ARENA_ORIGIN.y + 0.4,
  maxAmmo: 3,
  /** seconds between throws */
  cooldown: 0.4,
  /** throw speed along the look direction + extra upward speed */
  speed: 22,
  lift: 3.2,
  gravity: 13,
  /** snowball radius (added to the player capsule radius for hits) */
  ballRadius: 0.16,
  /** max flight time */
  life: 3,
  /** refill zone radius around a pile, seconds per ball while standing in it */
  pileRadius: 1.9,
  pileRefill: 0.3,
  /** snow on a pile: each ball taken uses one; regrows one every pileRegrow seconds */
  pileStock: 6,
  pileRegrow: 4,
  /** passive regen: one ball every n seconds */
  regen: 6,
  /** victim can't be scored on again for this long */
  hitGrace: 0.45,
  knock: 7.5,
  knockUp: 4.5,
  stun: 0.55,
} as const;

/** throw as sent to clients: start position, velocity and play time of the throw */
export interface SnowThrow { o: [number, number, number]; v: [number, number, number]; t: number }

/** position of a thrown snowball `dt` seconds after the throw (writes into `out`) */
export function snowPos(th: SnowThrow, dt: number, out: { x: number; y: number; z: number }) {
  out.x = th.o[0] + th.v[0] * dt;
  out.y = th.o[1] + th.v[1] * dt - 0.5 * SNOW.gravity * dt * dt;
  out.z = th.o[2] + th.v[2] * dt;
  return out;
}

/** start velocity for a throw along the look direction (yaw/pitch like InputFrame) */
export function snowVelocity(yaw: number, pitch: number): [number, number, number] {
  const cp = Math.cos(pitch);
  return [Math.sin(yaw) * cp * SNOW.speed, -Math.sin(pitch) * SNOW.speed + SNOW.lift, Math.cos(yaw) * cp * SNOW.speed];
}

const SNOWC = ['#f4f8ff', '#eaf3ff', '#f8fbff'];
const ICE = ['#cfe6ff', '#bfe0ff', '#d9ecff'];
const FLAGS = ['#ff5a5f', '#ffd36e', '#7fd1ff', '#9be27a', '#c58cff', '#ff9f80'];

export const snowball: MinigameDef = {
  info: {
    id: 'snowball',
    name: 'Schneeballschlacht',
    icon: '❄️',
    description: 'Bewirf die anderen mit Schneebällen! Jeder Treffer gibt einen Punkt. Nachschub gibt es an den Schneehaufen.',
    controls: 'WASD laufen · Leertaste springen · Maus zielen · Linksklick werfen',
    duration: 50,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const R = SNOW.radius;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };
    const top = SNOW.floorTop;

    // --- floor: octagon of snow, icy rim below ---
    add({ kind: 'cyl', x: ox, y: oy, z: oz, hx: R, hy: 0.4, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#e4eefa', tag: 'floor' });
    add({ kind: 'cyl', x: ox, y: oy - 1.1, z: oz, hx: R - 0.6, hy: 0.7, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#a8d4ff', collide: false });
    add({ kind: 'cyl', x: ox, y: oy - 2.4, z: oz, hx: R - 3, hy: 0.6, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#8cc4f5', collide: false });
    // a few icy patches on the floor (decor, flat)
    for (let i = 0; i < 7; i++) {
      const a = rnd() * Math.PI * 2, d = 3 + rnd() * (R - 6);
      add({ kind: 'cyl', x: ox + Math.cos(a) * d, y: top + 0.005, z: oz + Math.sin(a) * d, hx: 0.8 + rnd() * 1.2, hy: 0.01, hz: 0, tess: 6, yaw: rnd() * 3, color: ICE[i % ICE.length], collide: false });
    }

    // --- outer snowbank (visible, low) + invisible wall on top ---
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rr = R * Math.cos(Math.PI / 8) - 0.6;
      const side = 2 * R * Math.sin(Math.PI / 8);
      add({ kind: 'box', x: ox + Math.sin(a) * rr, y: top + 0.45, z: oz + Math.cos(a) * rr, hx: side / 2 + 0.3, hy: 0.45, hz: 0.6, yaw: a, color: ICE[i % 3], tag: 'bank' });
      add({ kind: 'box', x: ox + Math.sin(a) * (rr + 0.2), y: top + 2.4, z: oz + Math.cos(a) * (rr + 0.2), hx: side / 2 + 0.4, hy: 1.6, hz: 0.3, yaw: a, color: '#ffffff', visible: false, tag: 'wall' });
    }

    // --- cover: one quadrant generated from the seed, repeated 4x rotated (fair) ---
    const rot = (x: number, z: number, k: number) => {
      const a = k * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
      return { x: x * c + z * s, z: -x * s + z * c };
    };
    type Piece = { kind: 'wall' | 'fort' | 'igloo' | 'tree' | 'snowman'; x: number; z: number; yaw: number; len: number };
    const pieces: Piece[] = [];
    // quadrant spans angle [0, 90°) measured from +Z toward +X; spawns sit on the diagonals at r=13.5
    // inner wall pieces on the axes between quadrants
    const wallR = 5.5 + rnd() * 2;
    pieces.push({ kind: 'wall', x: 0, z: wallR, yaw: (rnd() - 0.5) * 0.4, len: 2 + rnd() * 1.2 });
    // a fort (U shaped) near the middle of the quadrant
    // the fort sits beside the spawn's line to the center (its own spawn pair stands on the other side)
    const fortSide = rnd() < 0.5 ? -1 : 1;
    const fa = Math.PI / 4 + fortSide * (0.42 + rnd() * 0.12), fr = 8 + rnd() * 1.4;
    pieces.push({ kind: 'fort', x: Math.sin(fa) * fr, z: Math.cos(fa) * fr, yaw: fa + Math.PI, len: 1.6 + rnd() * 0.6 });
    // an outer wall on the axis near the rim
    const owr = 12.4 + rnd();
    pieces.push({ kind: 'wall', x: 0, z: owr, yaw: Math.PI / 2 + (rnd() - 0.5) * 0.6, len: 1.4 + rnd() * 0.6 });
    // low hop-over wall
    const la = Math.PI / 4 + (rnd() < 0.5 ? -1 : 1) * (0.45 + rnd() * 0.2), lr = 4 + rnd() * 1.5;
    pieces.push({ kind: 'wall', x: Math.sin(la) * lr, z: Math.cos(la) * lr, yaw: la, len: -(1.4 + rnd()) });
    // trees and a snowman near the rim
    for (let i = 0; i < 2; i++) {
      const ta = Math.PI / 4 + (i ? 1 : -1) * (0.45 + rnd() * 0.25), tr = 14.2 + rnd() * 0.8;
      pieces.push({ kind: 'tree', x: Math.sin(ta) * tr, z: Math.cos(ta) * tr, yaw: rnd() * 3, len: 0.9 + rnd() * 0.4 });
    }
    const sa = Math.PI / 4 - fortSide * (0.55 + rnd() * 0.2), sr = 10.2 + rnd();
    pieces.push({ kind: 'snowman', x: Math.sin(sa) * sr, z: Math.cos(sa) * sr, yaw: sa, len: 1 });

    for (let k = 0; k < 4; k++) {
      for (const p of pieces) {
        const q = rot(p.x, p.z, k);
        const x = ox + q.x, z = oz + q.z, yaw = p.yaw + k * Math.PI / 2;
        if (p.kind === 'wall') {
          const low = p.len < 0, len = Math.abs(p.len);
          const hy = low ? 0.42 : 0.85;
          add({ kind: 'box', x, y: top + hy, z, hx: len, hy, hz: 0.4, yaw, color: low ? '#c4e2ff' : SNOWC[k % 3], tag: 'cover' });
          // snow "bricks" on top for the look
          const n = Math.max(2, Math.round(len * 1.2));
          for (let b = 0; b < n; b++) {
            const off = -len + (b + 0.5) * (2 * len / n);
            add({ kind: 'box', x: x + Math.cos(yaw) * off, y: top + hy * 2 + 0.1, z: z - Math.sin(yaw) * off, hx: len / n - 0.06, hy: 0.1, hz: 0.42, yaw, color: b % 2 ? '#ffffff' : '#bcdcff', collide: false });
          }
        } else if (p.kind === 'fort') {
          // U: back wall facing the center plus two short side walls, a flag
          const len = p.len, c = Math.cos(yaw), s = Math.sin(yaw);
          add({ kind: 'box', x, y: top + 0.8, z, hx: len, hy: 0.8, hz: 0.45, yaw, color: '#eaf3ff', tag: 'cover' });
          for (const sd of [-1, 1]) {
            const sx = x + c * sd * (len - 0.4) - s * 1.1, sz = z - s * sd * (len - 0.4) - c * 1.1;
            add({ kind: 'box', x: sx, y: top + 0.6, z: sz, hx: 0.4, hy: 0.6, hz: 0.9, yaw, color: '#f4f8ff', tag: 'cover' });
            add({ kind: 'cyl', x: x + c * sd * len, y: top + 1.0, z: z - s * sd * len, hx: 0.55, hy: 1.0, hz: 0, tess: 8, color: '#dcecff', tag: 'cover' });
            add({ kind: 'cyl', x: x + c * sd * len, y: top + 2.1, z: z - s * sd * len, hx: 0.62, hy: 0.12, hz: 0, tess: 8, color: '#ffffff', collide: false });
          }
          add({ kind: 'cyl', x, y: top + 2.4, z, hx: 0.05, hy: 0.9, hz: 0, tess: 5, color: '#8a5a3a', collide: false });
          add({ kind: 'box', x: x + c * 0.35, y: top + 3.0, z: z - s * 0.35, hx: 0.32, hy: 0.22, hz: 0.02, yaw, color: FLAGS[k], collide: false });
        } else if (p.kind === 'tree') {
          const sc = p.len;
          add({ kind: 'cyl', x, y: top + 0.5 * sc, z, hx: 0.22 * sc, hy: 0.5 * sc, hz: 0, tess: 6, color: '#8a5a3a', tag: 'cover' });
          const greens = ['#4f9d74', '#5fae7a', '#6fbf8a'];
          for (let l = 0; l < 3; l++) {
            add({ kind: 'cyl', x, y: top + (1.2 + l * 0.75) * sc, z, hx: (1.3 - l * 0.35) * sc, hy: 0.35 * sc, hz: 0, tess: 6, yaw: p.yaw + l * 0.5, color: greens[l], collide: l === 0 });
            add({ kind: 'cyl', x, y: top + (1.58 + l * 0.75) * sc, z, hx: (1.05 - l * 0.3) * sc, hy: 0.05 * sc, hz: 0, tess: 6, yaw: p.yaw + l * 0.5, color: '#ffffff', collide: false });
          }
        } else if (p.kind === 'snowman') {
          add({ kind: 'cyl', x, y: top + 0.45, z, hx: 0.6, hy: 0.45, hz: 0, tess: 8, color: '#ffffff', tag: 'cover' });
          add({ kind: 'cyl', x, y: top + 1.15, z, hx: 0.42, hy: 0.3, hz: 0, tess: 8, color: '#f6faff', tag: 'cover' });
          add({ kind: 'cyl', x, y: top + 1.65, z, hx: 0.3, hy: 0.22, hz: 0, tess: 8, color: '#ffffff', collide: false });
          add({ kind: 'cyl', x, y: top + 2.0, z, hx: 0.24, hy: 0.16, hz: 0, tess: 8, color: '#2b2d3a', collide: false });
          add({ kind: 'box', x: x - Math.sin(yaw) * 0.32, y: top + 1.65, z: z - Math.cos(yaw) * 0.32, hx: 0.05, hy: 0.05, hz: 0.18, yaw, color: '#ff8a2a', collide: false });
          add({ kind: 'box', x, y: top + 1.36, z, hx: 0.36, hy: 0.06, hz: 0.36, yaw: yaw + 0.3, color: FLAGS[(k + 2) % FLAGS.length], collide: false });
        }
      }
    }

    // --- center: big igloo ---
    add({ kind: 'cyl', x: ox, y: top + 0.75, z: oz, hx: 2.3, hy: 0.75, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#eef6ff', tag: 'cover' });
    add({ kind: 'cyl', x: ox, y: top + 1.75, z: oz, hx: 1.7, hy: 0.25, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#f6faff', tag: 'cover' });
    add({ kind: 'cyl', x: ox, y: top + 2.15, z: oz, hx: 1.0, hy: 0.15, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#ffffff', tag: 'cover' });
    // ice-brick lines
    add({ kind: 'cyl', x: ox, y: top + 0.75, z: oz, hx: 2.33, hy: 0.04, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#cfe6ff', collide: false });
    add({ kind: 'cyl', x: ox, y: top + 1.5, z: oz, hx: 2.05, hy: 0.04, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#cfe6ff', collide: false });

    // --- snow piles (refill): on the axes between the quadrants, between inner and outer wall ---
    const pr = 9.2;
    for (let k = 0; k < 4; k++) {
      const q = rot(0, pr, k);
      const x = ox + q.x, z = oz + q.z;
      add({ kind: 'cyl', x, y: top + 0.01, z, hx: SNOW.pileRadius, hy: 0.012, hz: 0, tess: 8, color: '#bfe3ff', collide: false, tag: 'pile' });
      add({ kind: 'cyl', x, y: top + 0.14, z, hx: 1.05, hy: 0.14, hz: 0, tess: 7, yaw: k, color: '#ffffff', collide: false });
      add({ kind: 'cyl', x, y: top + 0.36, z, hx: 0.6, hy: 0.12, hz: 0, tess: 7, yaw: k + 1, color: '#f4f9ff', collide: false });
    }

    // --- spectator platform ---
    add({ kind: 'box', x: ox, y: oy + 15, z: oz - R - 4, hx: 4, hy: 0.3, hz: 2, color: '#dcecff', tag: 'spectator' });

    // spawns on the diagonals (inside each quadrant), facing the center
    const spawns: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 4 + (i % 4) * Math.PI / 2 - (i >= 4 ? fortSide * 0.34 : 0);
      const r = i >= 4 ? 12.2 : 13.5;
      spawns.push({ x: ox + Math.sin(a) * r, y: top + 1.0, z: oz + Math.cos(a) * r });
    }
    // fill order: opposite quadrants first
    const order = [0, 2, 1, 3, 4, 6, 5, 7];
    return { objects, spawns: order.map((i) => spawns[i]), spectator: { x: ox, y: oy + 16.5, z: oz - R - 4 }, killY: oy - 9 };
  },
};

/** pile centers of an arena (tag 'pile') */
export function snowPiles(a: ArenaDef): { x: number; z: number }[] {
  return a.objects.filter((o) => o.tag === 'pile').map((o) => ({ x: o.x, z: o.z }));
}
