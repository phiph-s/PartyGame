import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Panzerduell: toy tanks in a wooden-block room, seen from above. Slow bullets that bounce once,
 * cork blocks that break, mines on right click. The bullet path math (2D in XZ, analytic against
 * the arena boxes incl. rotated ones) lives here so server and client compute the same flight.
 */

export const TANKS = {
  /** room half extents (inner floor) */
  hx: 13, hz: 9,
  floorY: ARENA_ORIGIN.y + 0.3,
  bulletSpeed: 7,
  bulletR: 0.16,
  bounces: 1,
  maxBullets: 3,
  fireCooldown: 0.3,
  /** muzzle distance from the tank center */
  muzzle: 0.95,
  /** bullet center vs tank center (XZ) */
  hitR: 0.62,
  /** the shooter's own bullet can't hit them right after the shot */
  ownSafe: 0.3,
  bulletLife: 14,
  lives: 3,
  respawnSafe: 2,
  maxMines: 2,
  mineArm: 1.0,
  mineFuse: 6,
  mineTrigger: 1.1,
  mineRadius: 2.3,
} as const;

/** wall pieces for the bullet math, precomputed from the arena */
export interface TankWall {
  i: number; cx: number; cz: number; hx: number; hz: number;
  /** local X axis in world = (c, -s), local Z axis = (s, c) */
  c: number; s: number;
  cork: boolean;
}

export function tankWalls(arena: ArenaDef): TankWall[] {
  const out: TankWall[] = [];
  arena.objects.forEach((o, i) => {
    if (o.kind !== 'box' || o.collide === false || !(o.tag === 'wall' || o.tag === 'cork')) return;
    const yaw = o.yaw ?? 0;
    out.push({ i, cx: o.x, cz: o.z, hx: o.hx, hz: o.hz, c: Math.cos(yaw), s: Math.sin(yaw), cork: o.tag === 'cork' });
  });
  return out;
}

export interface WallHit { t: number; nx: number; nz: number; wall: number }

/**
 * Earliest hit of a circle (radius r) moving from (x,z) along unit (dx,dz) within maxT against the
 * walls (each box expanded by r in its own frame). Only faces the circle moves into count, so a
 * bullet that just bounced (or starts touching a wall) can always leave. Result in `out`; t = Infinity: none.
 */
export function castWalls(walls: readonly TankWall[], isOff: (i: number) => boolean, x: number, z: number, dx: number, dz: number, maxT: number, r: number, out: WallHit): WallHit {
  out.t = Infinity; out.wall = -1; out.nx = 0; out.nz = 0;
  for (let k = 0; k < walls.length; k++) {
    const w = walls[k];
    if (isOff(w.i)) continue;
    const px = x - w.cx, pz = z - w.cz;
    // into box space
    const lx = px * w.c - pz * w.s, lz = px * w.s + pz * w.c;
    const ldx = dx * w.c - dz * w.s, ldz = dx * w.s + dz * w.c;
    const ex = w.hx + r, ez = w.hz + r;
    let tmin = -Infinity, tmax = Infinity, ax = 0, az = 0;
    if (Math.abs(ldx) < 1e-9) { if (lx <= -ex || lx >= ex) continue; }
    else {
      let t1 = (-ex - lx) / ldx, t2 = (ex - lx) / ldx, n = -1;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; n = 1; }
      if (t1 > tmin) { tmin = t1; ax = n; az = 0; }
      if (t2 < tmax) tmax = t2;
    }
    if (Math.abs(ldz) < 1e-9) { if (lz <= -ez || lz >= ez) continue; }
    else {
      let t1 = (-ez - lz) / ldz, t2 = (ez - lz) / ldz, n = -1;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; n = 1; }
      if (t1 > tmin) { tmin = t1; ax = 0; az = n; }
      if (t2 < tmax) tmax = t2;
    }
    if (tmax < tmin || tmax <= 0) continue;
    let t = tmin;
    if (t < 0) {
      // starts inside the expanded box: push out through the closest face, only if moving into it
      const pxp = ex - Math.abs(lx), pzp = ez - Math.abs(lz);
      if (pxp < pzp) { ax = Math.sign(lx) || 1; az = 0; } else { ax = 0; az = Math.sign(lz) || 1; }
      t = 0;
    }
    if (ax * ldx + az * ldz >= 0) continue; // moving out of that face
    if (t > maxT || t >= out.t) continue;
    out.t = t; out.wall = w.i;
    // local normal back to world: X axis (c,-s), Z axis (s,c)
    out.nx = ax * w.c + az * w.s;
    out.nz = -ax * w.s + az * w.c;
  }
  return out;
}

/** a bullet's flight parameters: at time `t` it was at (x,z) flying along (dx,dz) with `n` bounces left */
export interface TankBullet { i: number; o: number; x: number; z: number; dx: number; dz: number; n: number; t: number }

export interface Travel {
  x: number; z: number; dx: number; dz: number; n: number;
  dead: boolean;
  /** wall index of the last hit (bounce or death), -1 none */
  wall: number;
  /** a cork block that stopped the bullet (-1 none) */
  cork: number;
  bounced: number;
  /** distance flown since the last bounce (trail length) */
  since: number;
}

const hitTmp: WallHit = { t: 0, nx: 0, nz: 0, wall: -1 };

/**
 * Fly a bullet `dist` meters through the walls: reflect on a wall while bounces are left,
 * die on the next one; cork blocks always stop it (and break). Mutates `s`.
 */
export function travel(walls: readonly TankWall[], isOff: (i: number) => boolean, s: Travel, dist: number, corkOf: (i: number) => boolean) {
  let left = dist;
  for (let guard = 0; guard < 6 && left > 0 && !s.dead; guard++) {
    const h = castWalls(walls, isOff, s.x, s.z, s.dx, s.dz, left, TANKS.bulletR, hitTmp);
    if (h.t === Infinity) { s.x += s.dx * left; s.z += s.dz * left; s.since += left; return s; }
    s.x += s.dx * h.t; s.z += s.dz * h.t; left -= h.t; s.since += h.t;
    s.wall = h.wall;
    if (corkOf(h.wall)) { s.dead = true; s.cork = h.wall; return s; }
    if (s.n <= 0) { s.dead = true; return s; }
    s.n--; s.bounced++;
    const dot = s.dx * h.nx + s.dz * h.nz;
    s.dx -= 2 * dot * h.nx; s.dz -= 2 * dot * h.nz;
    const l = Math.hypot(s.dx, s.dz) || 1;
    s.dx /= l; s.dz /= l;
    s.since = 0;
  }
  return s;
}

export function travelFrom(b: TankBullet, s: Travel): Travel {
  s.x = b.x; s.z = b.z; s.dx = b.dx; s.dz = b.dz; s.n = b.n;
  s.dead = false; s.wall = -1; s.cork = -1; s.bounced = 0; s.since = 0;
  return s;
}
export function newTravel(): Travel { return { x: 0, z: 0, dx: 0, dz: 1, n: 0, dead: false, wall: -1, cork: -1, bounced: 0, since: 0 }; }

/** spawn points (XZ offsets from the origin): mirrored pairs, so player 0 and 1 face each other */
const SPAWNS: [number, number][] = [
  [-10.8, -6.8], [10.8, 6.8], [10.8, -6.8], [-10.8, 6.8], [0, -7.2], [0, 7.2], [-10.8, 0], [10.8, 0],
];

const WOOD = ['#c98b5a', '#d49a62', '#b97c4e'];

export const tanks: MinigameDef = {
  info: {
    id: 'tanks',
    name: 'Panzerduell',
    icon: '🪖',
    description: 'Spielzeug-Panzer: Die Kugeln sind langsam und prallen einmal ab. 3 Leben – wer zuletzt fährt, gewinnt!',
    controls: 'W/S fahren · A/D drehen · Maus zielen · Klick schießen · Rechtsklick Mine',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed * 7919 + 13);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const { hx: HX, hz: HZ } = TANKS;
    const objects: ArenaObject[] = [];
    objects.push({ kind: 'box', x: ox, y: oy, z: oz, hx: HX + 1, hy: 0.3, hz: HZ + 1, color: '#efe1c0', tag: 'floor' });
    const wallH = 0.55, wy = oy + 0.3 + wallH;
    // outer walls (thick wooden beams)
    objects.push({ kind: 'box', x: ox, y: wy, z: oz + HZ + 0.5, hx: HX + 1, hy: wallH, hz: 0.5, color: '#a86d43', tag: 'wall' });
    objects.push({ kind: 'box', x: ox, y: wy, z: oz - HZ - 0.5, hx: HX + 1, hy: wallH, hz: 0.5, color: '#a86d43', tag: 'wall' });
    objects.push({ kind: 'box', x: ox + HX + 0.5, y: wy, z: oz, hx: 0.5, hy: wallH, hz: HZ, color: '#a86d43', tag: 'wall' });
    objects.push({ kind: 'box', x: ox - HX - 0.5, y: wy, z: oz, hx: 0.5, hy: wallH, hz: HZ, color: '#a86d43', tag: 'wall' });

    // interior: random pieces in one half, mirrored through the center (fair for every spawn pair)
    interface P { x: number; z: number; hx: number; hz: number; yaw: number; cork: boolean }
    const placed: P[] = [];
    const radius = (p: P) => Math.hypot(p.hx, p.hz);
    const fits = (p: P) => {
      if (p.yaw !== 0 && (Math.abs(p.x) + radius(p) > HX - 1.8 || Math.abs(p.z) + radius(p) > HZ - 1.8)) return false;
      if (Math.abs(p.x) + p.hx > HX - 1.8 || Math.abs(p.z) + p.hz > HZ - 1.8) return false;
      for (const [sx, sz] of SPAWNS) if (boxDist(p, sx, sz) < 2.6) return false;
      for (const q of placed) {
        // keep lanes wide enough for a tank between pieces
        if (Math.hypot(p.x - q.x, p.z - q.z) - radius(p) - radius(q) > 2) continue;
        if (boxGap(p, q) < 1.9) return false;
      }
      return true;
    };
    const add = (p: P) => { placed.push(p); placed.push({ ...p, x: -p.x, z: -p.z }); };
    // a center piece now and then
    const centerKind = Math.floor(rnd() * 3);
    if (centerKind === 0) placed.push({ x: 0, z: 0, hx: 1.5, hz: 0.5, yaw: 0, cork: false });
    else if (centerKind === 1) placed.push({ x: 0, z: 0, hx: 0.5, hz: 2, yaw: 0, cork: false });
    else placed.push({ x: 0, z: 0, hx: 0.75, hz: 0.75, yaw: Math.PI / 4, cork: true });
    let walls = 0, corks = 0;
    for (let tries = 0; tries < 400 && (walls < 6 || corks < 3); tries++) {
      const cork = walls >= 3 && corks < 3 && rnd() < 0.45;
      let p: P;
      if (cork) {
        p = { x: Math.round((rnd() * 2 - 1) * (HX - 3)), z: Math.round((rnd() * 2 - 1) * (HZ - 3)), hx: 0.5, hz: 0.5, yaw: 0, cork: true };
      } else {
        const len = 1 + Math.floor(rnd() * 3); // half length 1..3 m
        const r = rnd();
        p = r < 0.45
          ? { x: Math.round((rnd() * 2 - 1) * (HX - 3)), z: Math.round((rnd() * 2 - 1) * (HZ - 3)), hx: len + 0.5, hz: 0.5, yaw: 0, cork: false }
          : r < 0.85
            ? { x: Math.round((rnd() * 2 - 1) * (HX - 3)), z: Math.round((rnd() * 2 - 1) * (HZ - 3)), hx: 0.5, hz: len + 0.5, yaw: 0, cork: false }
            : { x: Math.round((rnd() * 2 - 1) * (HX - 4)), z: Math.round((rnd() * 2 - 1) * (HZ - 4)), hx: 1.6, hz: 0.45, yaw: rnd() < 0.5 ? Math.PI / 4 : -Math.PI / 4, cork: false };
      }
      if (Math.abs(p.x) < 1.2 && Math.abs(p.z) < 1.2) continue; // mirror would overlap itself
      const mir = { ...p, x: -p.x, z: -p.z };
      if (!fits(p)) continue;
      placed.push(p);
      if (!fits(mir)) { placed.pop(); continue; }
      placed.pop();
      add(p);
      if (cork) corks++; else walls++;
    }
    for (const p of placed) {
      objects.push({
        kind: 'box', x: ox + p.x, y: p.cork ? oy + 0.3 + 0.45 : wy, z: oz + p.z, hx: p.hx, hy: p.cork ? 0.45 : wallH, hz: p.hz, yaw: p.yaw || undefined,
        color: p.cork ? '#f3d28f' : WOOD[Math.floor(rnd() * WOOD.length)], tag: p.cork ? 'cork' : 'wall',
      });
    }
    // spectator balcony above one long side
    // (out players fly around freely; the balcony sits low and out of the way so it casts no shadow inside)
    objects.push({ kind: 'box', x: ox, y: oy - 3, z: oz - HZ - 9, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });

    const spawns = SPAWNS.map(([x, z]) => ({ x: ox + x, y: oy + 0.3 + 1.0, z: oz + z }));
    return { objects, spawns, spectator: { x: ox, y: oy - 1.5, z: oz - HZ - 9 }, killY: oy - 10 };
  },
};

/** heading from a spawn towards the room center */
export function tankSpawnHeading(x: number, z: number) {
  return Math.atan2(ARENA_ORIGIN.x - x, ARENA_ORIGIN.z - z);
}

/** distance from a point to a (possibly rotated) piece's outline (0 inside) */
function boxDist(p: { x: number; z: number; hx: number; hz: number; yaw: number }, x: number, z: number) {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const px = x - p.x, pz = z - p.z;
  const lx = Math.abs(px * c - pz * s) - p.hx, lz = Math.abs(px * s + pz * c) - p.hz;
  return Math.hypot(Math.max(0, lx), Math.max(0, lz));
}
/** rough gap between two pieces: sample the corners/edges of one against the other */
function boxGap(a: { x: number; z: number; hx: number; hz: number; yaw: number }, b: { x: number; z: number; hx: number; hz: number; yaw: number }) {
  let best = Infinity;
  const ptsOf = (p: typeof a) => {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw), pts: [number, number][] = [];
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
      if (i !== 0 && i !== 4 && j !== 0 && j !== 4) continue;
      const lx = (i / 2 - 1) * p.hx, lz = (j / 2 - 1) * p.hz;
      // local -> world: X axis (c,-s), Z axis (s,c)
      pts.push([p.x + lx * c + lz * s, p.z - lx * s + lz * c]);
    }
    return pts;
  };
  for (const [x, z] of ptsOf(a)) best = Math.min(best, boxDist(b, x, z));
  for (const [x, z] of ptsOf(b)) best = Math.min(best, boxDist(a, x, z));
  return best;
}
