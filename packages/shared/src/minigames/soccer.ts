import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Ballkönig: free-for-all football on an octagonal pitch with a goal in each of the four
 * axis-facing sides. Whoever touched the ball last scores when it is fully inside any goal.
 *
 * The ball uses a tiny deterministic sphere simulation (`stepBall`) shared by server and
 * client: the server is authoritative, clients run the very same code from the last
 * server state (extrapolation) and only blend out small corrections.
 * All pitch coordinates below are relative to ARENA_ORIGIN (y = 0 is the grass surface).
 */

export const SOCCER = {
  /** apothem of the octagonal pitch (inner wall face) */
  apothem: 13,
  /** half width / depth / height of each goal */
  goalHalf: 3,
  goalDepth: 2.2,
  goalHeight: 2.6,
  postR: 0.14,
  wallH: 1.1,
  wallT: 0.5,
  ballR: 0.9,
  gravity: 20,
  /** linear damping (air + grass) and extra rolling damping on the ground */
  damping: 0.25,
  rollDamping: 0.45,
  bounce: 0.6,
  floorBounce: 0.5,
  /** ball/player restitution: how much faster the ball leaves than the player runs */
  playerBounce: 0.65,
  kickSpeed: 15,
  kickLift: 4.5,
  kickRange: 2.5,
  kickCone: Math.PI / 3,
  kickCooldown: 0.6,
  resetDelay: 1.6,
  dropHeight: 4,
  substeps: 2,
} as const;

/** Unit normals of the 8 octagon sides (even index = axis side with a goal). */
export const SIDE_N: readonly { x: number; z: number }[] = Array.from({ length: 8 }, (_, i) => ({
  x: Math.round(Math.cos((i * Math.PI) / 4) * 1e9) / 1e9,
  z: Math.round(Math.sin((i * Math.PI) / 4) * 1e9) / 1e9,
}));
/** goal k sits on side 2k */
export const GOALS = 4;
export const GOAL_NAMES = ['Osttor', 'Nordtor', 'Westtor', 'Südtor'] as const;
export const GOAL_COLORS = ['#ff6b7d', '#5fc4ff', '#ffd23f', '#7ee08a'] as const;

/** Ball state, pitch-relative (x/z around the center, y above the grass). */
export interface Ball { x: number; y: number; z: number; vx: number; vy: number; vz: number }

/** octagon side length for the apothem */
export const SIDE_LEN = 2 * SOCCER.apothem * Math.tan(Math.PI / 8);

/** sphere vs segment (radius rr) collision; returns the normal velocity change */
function hitSegment(b: Ball, ax: number, ay: number, az: number, bx: number, by: number, bz: number, rr: number, e: number): number {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 0 ? ((b.x - ax) * dx + (b.y - ay) * dy + (b.z - az) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + dx * t, qy = ay + dy * t, qz = az + dz * t;
  let nx = b.x - qx, ny = b.y - qy, nz = b.z - qz;
  const d = Math.hypot(nx, ny, nz);
  const min = SOCCER.ballR + rr;
  if (d >= min || d < 1e-6) return 0;
  nx /= d; ny /= d; nz /= d;
  b.x = qx + nx * min; b.y = qy + ny * min; b.z = qz + nz * min;
  const vn = b.vx * nx + b.vy * ny + b.vz * nz;
  if (vn >= 0) return 0;
  const j = -(1 + e) * vn;
  b.vx += nx * j; b.vy += ny * j; b.vz += nz * j;
  return j;
}

function stepOnce(b: Ball, dt: number): number {
  const S = SOCCER, R = S.ballR, A = S.apothem, GW = S.goalHalf, GD = S.goalDepth, GH = S.goalHeight;
  let impact = 0;
  // forces
  b.vy -= S.gravity * dt;
  const onGround = b.y <= R + 0.02;
  const damp = 1 / (1 + dt * (S.damping + (onGround ? S.rollDamping : 0)));
  b.vx *= damp; b.vz *= damp;
  b.vy *= 1 / (1 + dt * S.damping * 0.3);
  b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
  // grass
  if (b.y < R) {
    b.y = R;
    if (b.vy < 0) {
      if (b.vy < -2.5) impact = Math.max(impact, -b.vy);
      b.vy = b.vy < -1.2 ? -b.vy * S.floorBounce : 0;
    }
  }
  // octagon walls (axis sides have a goal opening below the crossbar)
  for (let i = 0; i < 8; i++) {
    const n = SIDE_N[i];
    const d = b.x * n.x + b.z * n.z;
    if (d <= A - R) continue;
    if (i % 2 === 0) {
      const l = -b.x * n.z + b.z * n.x;
      if (Math.abs(l) < GW && b.y < GH) continue; // goal mouth
    }
    const vn = b.vx * n.x + b.vz * n.z;
    b.x -= n.x * (d - (A - R)); b.z -= n.z * (d - (A - R));
    if (vn > 0) {
      b.vx -= n.x * vn * (1 + S.bounce); b.vz -= n.z * vn * (1 + S.bounce);
      impact = Math.max(impact, vn * (1 + S.bounce));
    }
  }
  // goals: posts, crossbar, net box
  for (let k = 0; k < GOALS; k++) {
    const n = SIDE_N[k * 2];
    const tx = -n.z, tz = n.x;
    const d = b.x * n.x + b.z * n.z;
    if (d < A - R - 0.5) continue;
    for (const s of [-1, 1]) {
      const px = n.x * A + tx * GW * s, pz = n.z * A + tz * GW * s;
      impact = Math.max(impact, hitSegment(b, px, 0, pz, px, GH, pz, S.postR, S.bounce));
    }
    impact = Math.max(impact, hitSegment(b, n.x * A - tx * GW, GH, n.z * A - tz * GW, n.x * A + tx * GW, GH, n.z * A + tz * GW, S.postR, S.bounce));
    const d2 = b.x * n.x + b.z * n.z;
    if (d2 <= A + 0.15) continue;
    // inside the goal: local (d, l, y) box clamp with soft net bounce
    let l = b.x * tx + b.z * tz;
    let dd = d2;
    let vd = b.vx * n.x + b.vz * n.z, vl = b.vx * tx + b.vz * tz;
    const net = 0.25;
    if (dd > A + GD - R) { dd = A + GD - R; if (vd > 0) { impact = Math.max(impact, vd); vd = -vd * net; } }
    if (Math.abs(l) > GW - R) { const sg = Math.sign(l); l = sg * (GW - R); if (vl * sg > 0) { impact = Math.max(impact, Math.abs(vl)); vl = -vl * net; } }
    if (b.y > GH - R) { b.y = GH - R; if (b.vy > 0) b.vy = -b.vy * net; }
    b.x = n.x * dd + tx * l; b.z = n.z * dd + tz * l;
    b.vx = n.x * vd + tx * vl; b.vz = n.z * vd + tz * vl;
  }
  return impact;
}

/** Advance the ball by dt (sub-stepped). Returns the strongest impact speed (for bounce sounds). */
export function stepBall(b: Ball, dt: number): number {
  let imp = 0;
  const h = dt / SOCCER.substeps;
  for (let i = 0; i < SOCCER.substeps; i++) imp = Math.max(imp, stepOnce(b, h));
  return imp;
}

/** Goal index the ball is fully inside, or -1. */
export function goalOf(b: Ball): number {
  const S = SOCCER;
  for (let k = 0; k < GOALS; k++) {
    const n = SIDE_N[k * 2];
    const d = b.x * n.x + b.z * n.z;
    const l = -b.x * n.z + b.z * n.x;
    if (d > S.apothem + S.ballR + 0.05 && Math.abs(l) < S.goalHalf && b.y < S.goalHeight) return k;
  }
  return -1;
}

export const soccer: MinigameDef = {
  info: {
    id: 'soccer',
    name: 'Ballkönig',
    icon: '⚽',
    description: 'Jeder gegen jeden: Schieß den Ball in eines der vier Tore! Wer ihn zuletzt berührt hat, bekommt das Tor.',
    controls: 'WASD laufen · Leertaste springen · Linksklick schießen · Reinlaufen dribbeln',
    duration: 60,
  },

  buildArena(seed): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const S = SOCCER, A = S.apothem;
    const rnd = seeded(seed ^ 0x50cce4);
    const objects: ArenaObject[] = [];
    const oct = (r: number) => r / Math.cos(Math.PI / 8);
    const add = (o: ArenaObject) => objects.push({ ...o, x: ox + o.x, y: oy + o.y, z: oz + o.z });
    const deco = (o: Omit<ArenaObject, 'collide'>) => add({ ...o, collide: false });
    const yawOf = (i: number) => -((i * Math.PI) / 4 + Math.PI / 2);

    // ground: running track octagon, grass octagon with mowing rings, markings
    add({ kind: 'cyl', x: 0, y: -0.4, z: 0, hx: oct(A + 4.5), hy: 0.4, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#d98a5e', tag: 'floor' });
    deco({ kind: 'cyl', x: 0, y: -1.6, z: 0, hx: oct(A + 3), hy: 0.8, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#8a7a66' });
    const rings = [A + 0.3, 11, 9, 7, 5];
    rings.forEach((r, i) => deco({ kind: 'cyl', x: 0, y: 0.005 + i * 0.004, z: 0, hx: oct(r), hy: 0.005, hz: 0, tess: 8, yaw: Math.PI / 8, color: i % 2 ? '#7fd36a' : '#6cc45a' }));
    const top = 0.03;
    deco({ kind: 'cyl', x: 0, y: top, z: 0, hx: 3.2, hy: 0.006, hz: 0, tess: 16, color: '#ffffff' });
    deco({ kind: 'cyl', x: 0, y: top + 0.004, z: 0, hx: 3.0, hy: 0.006, hz: 0, tess: 16, color: '#6cc45a' });
    deco({ kind: 'cyl', x: 0, y: top + 0.008, z: 0, hx: 0.3, hy: 0.006, hz: 0, tess: 8, color: '#ffffff' });
    deco({ kind: 'box', x: 0, y: top - 0.002, z: 0, hx: A, hy: 0.006, hz: 0.08, color: '#ffffff' });
    deco({ kind: 'box', x: 0, y: top - 0.002, z: 0, hx: 0.08, hy: 0.006, hz: A, color: '#ffffff' });

    // walls: low visible wall + tall invisible wall on top (keeps players and the view clean)
    for (let i = 0; i < 8; i++) {
      const n = SIDE_N[i];
      const tx = -n.z, tz = n.x;
      const yaw = yawOf(i);
      const dc = A + S.wallT / 2;
      const segs: [number, number][] = i % 2 === 0
        ? [[-(SIDE_LEN / 2 + 0.3), -S.goalHalf - S.postR], [S.goalHalf + S.postR, SIDE_LEN / 2 + 0.3]]
        : [[-(SIDE_LEN / 2 + 0.3), SIDE_LEN / 2 + 0.3]];
      for (const [l0, l1] of segs) {
        const lc = (l0 + l1) / 2, hl = (l1 - l0) / 2;
        const cx = n.x * dc + tx * lc, cz = n.z * dc + tz * lc;
        add({ kind: 'box', x: cx, y: S.wallH / 2, z: cz, hx: hl, hy: S.wallH / 2, hz: S.wallT / 2, yaw, color: i % 2 ? '#ffffff' : '#f4efe2', tag: 'wall' });
        add({ kind: 'box', x: cx, y: S.wallH + 0.06, z: cz, hx: hl, hy: 0.06, hz: S.wallT / 2 + 0.06, yaw, color: GOAL_COLORS[Math.floor(i / 2) % 4], collide: false });
        add({ kind: 'box', x: cx, y: 4.5, z: cz, hx: hl, hy: 3.4, hz: S.wallT / 2, yaw, color: '#ffffff', visible: false });
      }
      if (i % 2 === 0) {
        // goal k = i/2: posts + crossbar (visible), net box (invisible; the client draws nets)
        const k = i / 2, gc = GOAL_COLORS[k];
        for (const s of [-1, 1]) {
          add({ kind: 'cyl', x: n.x * A + tx * S.goalHalf * s, y: S.goalHeight / 2, z: n.z * A + tz * S.goalHalf * s, hx: S.postR, hy: S.goalHeight / 2, hz: 0, tess: 8, color: '#ffffff', tag: 'post' });
          add({ kind: 'cyl', x: n.x * (A + S.goalDepth) + tx * S.goalHalf * s, y: S.goalHeight / 2, z: n.z * (A + S.goalDepth) + tz * S.goalHalf * s, hx: 0.08, hy: S.goalHeight / 2, hz: 0, tess: 6, color: gc, collide: false });
          // side net walls
          add({ kind: 'box', x: n.x * (A + S.goalDepth / 2) + tx * (S.goalHalf + 0.1) * s, y: 2, z: n.z * (A + S.goalDepth / 2) + tz * (S.goalHalf + 0.1) * s, hx: 0.1, hy: 2, hz: S.goalDepth / 2, yaw, color: '#ffffff', visible: false });
        }
        add({ kind: 'box', x: n.x * A, y: S.goalHeight, z: n.z * A, hx: S.goalHalf, hy: S.postR, hz: S.postR, yaw, color: '#ffffff', tag: 'bar' });
        add({ kind: 'box', x: n.x * (A + S.goalDepth), y: S.goalHeight, z: n.z * (A + S.goalDepth), hx: S.goalHalf, hy: 0.08, hz: 0.08, yaw, color: gc, collide: false });
        add({ kind: 'box', x: n.x * (A + S.goalDepth + 0.15), y: 2, z: n.z * (A + S.goalDepth + 0.15), hx: S.goalHalf + 0.2, hy: 2, hz: 0.15, yaw, color: '#ffffff', visible: false });
        add({ kind: 'box', x: n.x * (A + S.goalDepth / 2), y: S.goalHeight + 0.25, z: n.z * (A + S.goalDepth / 2), hx: S.goalHalf + 0.2, hy: 0.1, hz: S.goalDepth / 2 + 0.1, yaw, color: '#ffffff', visible: false });
        // invisible wall above the goal mouth
        add({ kind: 'box', x: n.x * (A + S.wallT / 2), y: 5.4, z: n.z * (A + S.wallT / 2), hx: S.goalHalf + 0.2, hy: 2.6, hz: S.wallT / 2, yaw, color: '#ffffff', visible: false });
        // grass inside the goal + goal-area box lines
        deco({ kind: 'box', x: n.x * (A + S.goalDepth / 2), y: 0.006, z: n.z * (A + S.goalDepth / 2), hx: S.goalHalf + 0.05, hy: 0.006, hz: S.goalDepth / 2 + 0.3, yaw, color: '#6cc45a' });
        deco({ kind: 'box', x: n.x * (A - 2.2), y: top, z: n.z * (A - 2.2), hx: S.goalHalf + 1.5, hy: 0.006, hz: 0.08, yaw, color: '#ffffff' });
        for (const s of [-1, 1]) {
          deco({ kind: 'box', x: n.x * (A - 1.1) + tx * (S.goalHalf + 1.5) * s, y: top, z: n.z * (A - 1.1) + tz * (S.goalHalf + 1.5) * s, hx: 0.08, hy: 0.006, hz: 1.1, yaw, color: '#ffffff' });
        }
      }
      // stands: three stepped tiers with a cheering crowd
      const tierColors = ['#c9c2b4', '#b5ad9e', '#a39a8a'];
      const standLen = SIDE_LEN / 2 + 1.6 + 0.4;
      for (let t = 0; t < 3; t++) {
        const d = A + 3.1 + t * 1.3;
        const h = 0.6 + t * 0.9;
        const hl = standLen + t * 0.55;
        add({ kind: 'box', x: n.x * d, y: h / 2 - 0.2, z: n.z * d, hx: hl, hy: h / 2 + 0.2, hz: 0.65, yaw, color: tierColors[t], collide: false });
        const crowd = 5;
        for (let c = 0; c < crowd; c++) {
          const l = (c - (crowd - 1) / 2) * (hl * 2 / crowd) + (rnd() - 0.5) * 0.6;
          const cols = ['#ff5a5f', '#3fa7ff', '#ffc531', '#4fd67a', '#b06bff', '#ff8a3d', '#35e0d0', '#ff6fc4'];
          add({
            kind: 'box', x: n.x * (d + 0.1) + tx * l, y: h + 0.35, z: n.z * (d + 0.1) + tz * l,
            hx: 0.28, hy: 0.35, hz: 0.22, yaw, color: cols[Math.floor(rnd() * cols.length)], collide: false, tag: 'fan',
          });
        }
      }
    }
    // corner flags on the diagonal sides' ends
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      const r = oct(A) - 0.6;
      deco({ kind: 'cyl', x: Math.cos(a) * r, y: 0.8, z: Math.sin(a) * r, hx: 0.04, hy: 0.8, hz: 0, tess: 6, color: '#ffffff' });
      deco({ kind: 'box', x: Math.cos(a) * r, y: 1.4, z: Math.sin(a) * r + 0.2, hx: 0.02, hy: 0.15, hz: 0.2, color: GOAL_COLORS[Math.floor(((i + 1) % 8) / 2) % 4] });
    }
    // spectator box above one stand
    add({ kind: 'box', x: 0, y: 7, z: -(A + 7), hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });

    const spawns: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i * Math.PI) / 4;
      spawns.push({ x: ox + Math.cos(a) * 7.5, y: oy + 1.2, z: oz + Math.sin(a) * 7.5 });
    }
    // alternate around the circle so few players still spread out evenly
    const order = [0, 4, 2, 6, 1, 5, 3, 7];
    return { objects, spawns: order.map((i) => spawns[i]), spectator: { x: ox, y: oy + 8.5, z: oz - (A + 7) }, killY: oy - 10 };
  },
};
