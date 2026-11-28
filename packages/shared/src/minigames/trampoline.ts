import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Trampolin-Turm: a spiral tower of platforms ("levels") around a central trunk, connected by
 * glowing jump pads. Step on a pad and it launches you onto the next level (the server guides
 * the flight so it always lands on the target platform's center). Moving pads, timed pads,
 * a narrow beam and bumpers make it interesting. First on the summit wins.
 * All coordinates relative to ARENA_ORIGIN.
 */

export const TRAMP = {
  ringR: 7.5,
  levelH: [0, 7, 14, 21, 28, 35, 42, 50, 58] as readonly number[],
  /** gravity rising / falling (movement.ts: gravity 32, fallGravityMult 1.65) */
  gUp: 32,
  gDown: 32 * 1.65,
  /** pad trigger: feet within this height above the pad surface */
  trigAbove: 0.6,
  trigBelow: 0.25,
  trigExtraR: 0.3,
  /** fall this far below your level -> respawn there */
  fallBelow: 5,
  bumperR: 0.55,
  bumperH: 1.3,
  bumpSpeed: 10,
  bumpUp: 5,
  bumpCooldown: 0.7,
  timedPeriod: 3.2,
  timedOn: 1.6,
  timedWarn: 0.5,
  padBaseH: 0.2,
} as const;

export const LEVELS = TRAMP.levelH.length - 1; // summit = level 8

export interface Station { x: number; z: number; top: number; r: number; tess: number; color: string }
export type PadKind = 'normal' | 'strong' | 'timed' | 'moving' | 'super';
export interface Pad {
  x: number; z: number; top: number; r: number;
  /** level (station index) this pad launches you to */
  to: number;
  kind: PadKind;
  /** timed pads: group 0/1 alternate */
  group?: number;
  /** moving pads: oscillate along (ax, az) */
  ax?: number; az?: number; amp?: number; period?: number;
  /** minimum height above the target level at the apex (bigger = higher lob) */
  lob?: number;
}
export interface Bumper { kind: 'slide' | 'orbit'; x: number; z: number; top: number; ax: number; az: number; amp: number; period: number; phase: number }

const polar = (r: number, a: number) => ({ x: Math.cos(a) * r, z: Math.sin(a) * r });
const DEG = Math.PI / 180;

/** station (landing platform) of every level; 0 = start disk, LEVELS = summit */
export const STATIONS: Station[] = TRAMP.levelH.map((top, k) => {
  if (k === 0) return { x: 0, z: 0, top, r: 11, tess: 8, color: '#b5ec98' };
  const p = polar(TRAMP.ringR, k * 72 * DEG);
  const colors = ['', '#7fd1ff', '#ffd36e', '#9be27a', '#ff9f80', '#c7a4ff', '#7fd1ff', '#ffd36e', '#fff1b8'];
  const r = k === LEVELS ? 4 : k === 2 ? 2.3 : k === 7 ? 2.7 : 3.1;
  return { x: p.x, z: p.z, top, r, tess: 6, color: colors[k] };
});

const towards = (a: { x: number; z: number }, b: { x: number; z: number }, d: number) => {
  const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
  return { x: a.x + (dx / l) * d, z: a.z + (dz / l) * d };
};
/** point at distance d from `from`, rotated by `rot` around it relative to the direction to `to` */
const around = (from: { x: number; z: number }, to: { x: number; z: number }, d: number, rot: number) => {
  const a = Math.atan2(to.z - from.z, to.x - from.x) + rot;
  return { x: from.x + Math.cos(a) * d, z: from.z + Math.sin(a) * d };
};
/** unit vector perpendicular to a -> b */
const perp = (a: { x: number; z: number }, b: { x: number; z: number }) => {
  const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
  return { x: -dz / l, z: dx / l };
};

const S = STATIONS;

/** extra platforms holding a pad: reached over a narrow beam or with a jump over a gap */
export interface PadPlat { level: number; x: number; z: number; r: number; link: 'beam' | 'gap' }
export const PLATS: PadPlat[] = [
  { level: 2, ...around(S[3], S[2], 7, 38 * DEG), r: 1.4, link: 'beam' },
  { level: 5, ...around(S[6], S[5], 7.5, -45 * DEG), r: 1.5, link: 'gap' },
];

/** narrow beams from a station to its pad platform */
export const BEAMS = PLATS.filter((p) => p.link === 'beam').map((p) => {
  const st = S[p.level];
  const a = towards(st, p, st.r - 0.3), b = towards(p, st, p.r - 0.3);
  return { level: p.level, x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, len: Math.hypot(b.x - a.x, b.z - a.z), yaw: Math.atan2(b.z - a.z, b.x - a.x), hw: 0.42 };
});

const L3_BASE = towards(S[3], S[4], 1.7), L3_PERP = perp(S[3], S[4]);
const L4_BASE = towards(S[4], S[5], 1.8), L4_PERP = perp(S[4], S[5]);

export const PADS: Pad[] = [
  // start: three pads on an arc 6.8 m around level 1
  ...[290, 312, 334].map((b) => ({ x: S[1].x + Math.cos(b * DEG) * 6.8, z: S[1].z + Math.sin(b * DEG) * 6.8, top: 0, r: 1.0, to: 1, kind: 'normal' as const })),
  { ...towards(S[1], S[2], 1.8), top: S[1].top, r: 1.0, to: 2, kind: 'normal' },
  { x: PLATS[0].x, z: PLATS[0].z, top: S[2].top, r: 0.9, to: 3, kind: 'strong', lob: 4.5 },
  { ...L3_BASE, top: S[3].top, r: 0.9, to: 4, kind: 'moving', ax: L3_PERP.x, az: L3_PERP.z, amp: 1.5, period: 3.6 },
  { x: L4_BASE.x + L4_PERP.x * 1.05, z: L4_BASE.z + L4_PERP.z * 1.05, top: S[4].top, r: 0.85, to: 5, kind: 'timed', group: 0 },
  { x: L4_BASE.x - L4_PERP.x * 1.05, z: L4_BASE.z - L4_PERP.z * 1.05, top: S[4].top, r: 0.85, to: 5, kind: 'timed', group: 1 },
  { x: PLATS[1].x, z: PLATS[1].z, top: S[5].top, r: 0.95, to: 6, kind: 'normal' },
  { ...towards(S[6], S[7], 1.9), top: S[6].top, r: 1.0, to: 7, kind: 'strong', lob: 3 },
  { ...towards(S[7], S[8], 1.5), top: S[7].top, r: 0.95, to: 8, kind: 'super', lob: 3.5 },
];

export const BUMPERS: Bumper[] = (() => {
  const b0 = BEAMS[0];
  const bd = { x: Math.cos(b0.yaw), z: Math.sin(b0.yaw) };
  const l6a = towards(S[6], S[7], 0.7), l6d = perp(S[6], S[7]);
  const l7a = towards(S[7], S[8], 0.6), l7d = perp(S[7], S[8]);
  return [
    { kind: 'orbit', x: S[1].x, z: S[1].z, top: S[1].top, ax: 0, az: 0, amp: 2.0, period: 6, phase: 4 },
    { kind: 'slide', x: b0.x, z: b0.z, top: S[2].top, ax: -bd.z, az: bd.x, amp: 1.5, period: 2.6, phase: 0 },
    { kind: 'orbit', x: S[4].x, z: S[4].z, top: S[4].top, ax: 0, az: 0, amp: 2.2, period: 5, phase: 1 },
    { kind: 'slide', x: l6a.x, z: l6a.z, top: S[6].top, ax: l6d.x, az: l6d.z, amp: 2.2, period: 2.8, phase: 2 },
    { kind: 'slide', x: l7a.x, z: l7a.z, top: S[7].top, ax: l7d.x, az: l7d.z, amp: 1.9, period: 3.2, phase: 0.5 },
  ];
})();

/** pad center at play time t (moving pads oscillate) */
export function padPos(p: Pad, t: number): { x: number; z: number } {
  if (p.kind !== 'moving') return { x: p.x, z: p.z };
  const s = Math.sin((Math.max(0, t) / p.period!) * Math.PI * 2) * p.amp!;
  return { x: p.x + p.ax! * s, z: p.z + p.az! * s };
}
/** timed pads: phase in the on/off cycle */
export function padPhase(p: Pad, t: number): number {
  return (Math.max(0, t) + (p.group ?? 0) * TRAMP.timedPeriod / 2) % TRAMP.timedPeriod;
}
export function padActive(p: Pad, t: number): boolean {
  return p.kind !== 'timed' || padPhase(p, t) < TRAMP.timedOn;
}
export function bumperPos(b: Bumper, t: number): { x: number; z: number } {
  const w = (Math.max(0, t) / b.period) * Math.PI * 2 + b.phase;
  if (b.kind === 'orbit') return { x: b.x + Math.cos(w) * b.amp, z: b.z + Math.sin(w) * b.amp };
  const s = Math.sin(w) * b.amp;
  return { x: b.x + b.ax * s, z: b.z + b.az * s };
}

export interface Flight { vy: number; u: number; dx: number; dz: number; t1: number; T: number; top: number }

/**
 * Launch parameters from a pad at (x, z, top) to the center of level `to`: the apex is chosen so
 * the player clears the target platform's rim, the horizontal speed so they land on its center.
 */
export function launch(fromX: number, fromZ: number, fromTop: number, to: number, lob = 1.6): Flight {
  const st = STATIONS[to];
  const ddx = st.x - fromX, ddz = st.z - fromZ;
  const D = Math.hypot(ddx, ddz);
  const H = st.top - fromTop;
  const entry = Math.max(0, D - st.r - 0.5);
  let best: Flight | null = null;
  for (let m = lob; m < 9; m += 0.2) {
    const apex = Math.max(H, 0) + m;
    const vy = Math.sqrt(2 * TRAMP.gUp * apex);
    const t1 = vy / TRAMP.gUp;
    const T = t1 + Math.sqrt((2 * (apex - H)) / TRAMP.gDown);
    const u = D / T;
    const te = entry / Math.max(u, 0.01);
    const y = te <= t1 ? vy * te - 0.5 * TRAMP.gUp * te * te : apex - 0.5 * TRAMP.gDown * (te - t1) ** 2;
    best = { vy, u, dx: D > 0.01 ? ddx / D : 0, dz: D > 0.01 ? ddz / D : 0, t1, T, top: st.top };
    if (y >= H + 0.45) break;
  }
  return best!;
}

const PAD_COLORS: Record<PadKind, string> = { normal: '#35e0d0', strong: '#ff6fc4', timed: '#ffc531', moving: '#7fd1ff', super: '#ffdf4f' };
export const padColor = (p: Pad) => PAD_COLORS[p.kind];

export const trampoline: MinigameDef = {
  info: {
    id: 'trampoline',
    name: 'Trampolin-Turm',
    icon: '🦘',
    description: 'Hüpf über leuchtende Sprungfelder den Turm hinauf! Wer zuerst oben bei der Fahne ist, gewinnt. Runterfallen = zurück aufs letzte Level.',
    controls: 'WASD laufen · Leertaste springen · Auf Sprungfelder treten',
    duration: 60,
  },

  buildArena(seed): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x7a3b);
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => objects.push({ ...o, x: ox + o.x, y: oy + o.y, z: oz + o.z });
    const deco = (o: Omit<ArenaObject, 'collide'>) => add({ ...o, collide: false });

    // central trunk (tiers of octagons, slightly tapering) + roots
    const trunkTop = TRAMP.levelH[LEVELS] - 2;
    const trunkCols = ['#c9c2b4', '#b5ad9e'];
    const segs = 6;
    for (let i = 0; i < segs; i++) {
      const y0 = -6 + (i * (trunkTop + 6)) / segs, y1 = -6 + ((i + 1) * (trunkTop + 6)) / segs;
      add({ kind: 'cyl', x: 0, y: (y0 + y1) / 2, z: 0, hx: 1.9 - i * 0.12, hy: (y1 - y0) / 2, hz: 0, tess: 8, yaw: i * 0.2, color: trunkCols[i % 2], tag: 'trunk' });
    }

    // stations
    STATIONS.forEach((s, k) => {
      const hy = k === 0 ? 0.5 : 0.35;
      add({ kind: 'cyl', x: s.x, y: s.top - hy, z: s.z, hx: s.r, hy, hz: 0, tess: s.tess, yaw: k === 0 ? Math.PI / 8 : Math.PI / 6, color: s.color, tag: 'level:' + k });
      // darker underside + strut to the trunk
      if (k > 0) {
        deco({ kind: 'cyl', x: s.x, y: s.top - hy * 2 - 0.25, z: s.z, hx: s.r * 0.8, hy: 0.25, hz: 0, tess: s.tess, yaw: Math.PI / 6, color: '#a8957a' });
        const len = Math.hypot(s.x, s.z) - s.r * 0.5;
        const a = Math.atan2(s.z, s.x);
        if (k < LEVELS) deco({ kind: 'box', x: Math.cos(a) * len / 2, y: s.top - 1.1, z: Math.sin(a) * len / 2, hx: len / 2, hy: 0.25, hz: 0.3, yaw: -a, color: '#a8957a' });
        // rim stripe in a lighter tone
        deco({ kind: 'cyl', x: s.x, y: s.top + 0.004, z: s.z, hx: s.r * 0.55, hy: 0.006, hz: 0, tess: s.tess, yaw: Math.PI / 6, color: '#ffffff' });
        deco({ kind: 'cyl', x: s.x, y: s.top + 0.008, z: s.z, hx: s.r * 0.5, hy: 0.006, hz: 0, tess: s.tess, yaw: Math.PI / 6, color: s.color });
      } else {
        deco({ kind: 'cyl', x: 0, y: -1.6, z: 0, hx: s.r - 1, hy: 0.6, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#a8957a' });
      }
    });
    // pad platforms (narrow beam or jump gap)
    for (const p of PLATS) {
      const st = STATIONS[p.level];
      add({ kind: 'cyl', x: p.x, y: st.top - 0.3, z: p.z, hx: p.r, hy: 0.3, hz: 0, tess: 6, yaw: Math.PI / 6, color: st.color, tag: 'plat:' + p.level });
      deco({ kind: 'cyl', x: p.x, y: st.top - 0.85, z: p.z, hx: p.r * 0.7, hy: 0.25, hz: 0, tess: 6, yaw: Math.PI / 6, color: '#a8957a' });
    }
    for (const B of BEAMS) add({ kind: 'box', x: B.x, y: STATIONS[B.level].top - 0.2, z: B.z, hx: B.len / 2 + 0.2, hy: 0.2, hz: B.hw, yaw: -B.yaw, color: '#ffd36e', tag: 'beam' });
    // level 3: rail under the moving pad
    {
      const p = PADS.find((q) => q.kind === 'moving')!;
      add({ kind: 'box', x: p.x, y: S[3].top + 0.02, z: p.z, hx: (p.amp! + p.r) , hy: 0.02, hz: 0.25, yaw: -Math.atan2(p.az!, p.ax!), color: '#5a6b8a', collide: false });
    }

    // pads: white base (collides) + glowing top (deco, toggled / animated)
    PADS.forEach((p, i) => {
      const kin = p.kind === 'moving';
      add({ kind: 'cyl', x: p.x, y: p.top + TRAMP.padBaseH / 2, z: p.z, hx: p.r + 0.15, hy: TRAMP.padBaseH / 2, hz: 0, tess: 8, color: '#f4f1ea', tag: 'padbase:' + i, kinematic: kin });
      add({ kind: 'cyl', x: p.x, y: p.top + TRAMP.padBaseH + 0.03, z: p.z, hx: p.r, hy: 0.03, hz: 0, tess: 8, color: padColor(p), collide: false, tag: 'pad:' + i, kinematic: kin });
    });
    // bumpers (no collision: the server checks the distance and knocks you back)
    BUMPERS.forEach((b, i) => {
      const p = bumperPos(b, 0);
      add({ kind: 'cyl', x: p.x, y: b.top + TRAMP.bumperH / 2, z: p.z, hx: TRAMP.bumperR, hy: TRAMP.bumperH / 2, hz: 0, tess: 8, color: '#ff5a5f', collide: false, kinematic: true, tag: 'bump:' + i });
    });

    // summit flag
    const sm = STATIONS[LEVELS];
    deco({ kind: 'cyl', x: sm.x, y: sm.top + 3, z: sm.z, hx: 0.1, hy: 3, hz: 0, tess: 6, color: '#f4f1ea' });
    deco({ kind: 'cyl', x: sm.x, y: sm.top + 6.1, z: sm.z, hx: 0.22, hy: 0.15, hz: 0, tess: 8, color: '#ffd23f' });
    add({ kind: 'box', x: sm.x + 1.0, y: sm.top + 5.2, z: sm.z, hx: 0.95, hy: 0.6, hz: 0.04, color: '#ff5a5f', collide: false, tag: 'flag', kinematic: true });
    // summit crown ring of little pillars
    for (let i = 0; i < 6; i++) {
      const p = polar(sm.r - 0.35, i * 60 * DEG);
      deco({ kind: 'cyl', x: sm.x + p.x, y: sm.top + 0.25, z: sm.z + p.z, hx: 0.22, hy: 0.25, hz: 0, tess: 6, color: i % 2 ? '#ffd23f' : '#ffffff' });
    }

    // clouds around and below the tower
    for (let i = 0; i < 16; i++) {
      const a = rnd() * Math.PI * 2, r = 16 + rnd() * 16, y = -14 + rnd() * 60;
      const c = polar(r, a), s = 1.6 + rnd() * 2.6;
      deco({ kind: 'cyl', x: c.x, y, z: c.z, hx: s, hy: 0.5, hz: 0, tess: 7, yaw: rnd() * 3, color: '#ffffff' });
      deco({ kind: 'cyl', x: c.x + s * 0.6, y: y + 0.35, z: c.z + 0.4, hx: s * 0.6, hy: 0.5, hz: 0, tess: 7, color: '#f4f8ff' });
    }

    // spectator balcony next to the start
    const sp = polar(14, 200 * DEG);
    add({ kind: 'box', x: sp.x, y: 3, z: sp.z, hx: 2.5, hy: 0.3, hz: 2.5, color: '#c9c2b4', tag: 'spectator' });

    // spawns: arc under level 1, about 4 m in front of the three start pads (bearings 290..334)
    const spawns: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (258 + i * 13) * DEG;
      spawns.push({ x: ox + S[1].x + Math.cos(a) * 2.9, y: oy + 1.2, z: oz + S[1].z + Math.sin(a) * 2.9 });
    }
    const order = [3, 4, 2, 5, 1, 6, 0, 7];
    const look = 312 * DEG;
    return {
      objects,
      spawns: order.map((i) => spawns[i]),
      spectator: { x: ox + sp.x, y: oy + 4.5, z: oz + sp.z },
      killY: oy - 10,
      spawnYaw: Math.atan2(Math.cos(look), Math.sin(look)),
    };
  },

  animate(arena, t, set) {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const ix = trampIndices(arena);
    PADS.forEach((p, i) => {
      if (p.kind !== 'moving') return;
      const q = padPos(p, t);
      set(ix.base[i], ox + q.x, oy + p.top + TRAMP.padBaseH / 2, oz + q.z, 0);
      set(ix.glow[i], ox + q.x, oy + p.top + TRAMP.padBaseH + 0.03, oz + q.z, 0);
    });
    BUMPERS.forEach((b, i) => {
      const q = bumperPos(b, t);
      set(ix.bump[i], ox + q.x, oy + b.top + TRAMP.bumperH / 2, oz + q.z, t * 2);
    });
    const sm = STATIONS[LEVELS];
    const yaw = Math.sin(t * 1.3) * 0.25;
    set(ix.flag, ox + sm.x + Math.cos(yaw) * 1.0, oy + sm.top + 5.2, oz + sm.z - Math.sin(yaw) * 1.0, yaw);
  },
};

const ixCache = new WeakMap<ArenaDef, { base: number[]; glow: number[]; bump: number[]; flag: number }>();
/** arena object indices of pad bases, pad glow tops, bumpers and the summit flag (cached per arena) */
export function trampIndices(arena: ArenaDef) {
  let r = ixCache.get(arena);
  if (!r) {
    const find = (tag: string) => arena.objects.findIndex((o) => o.tag === tag);
    r = {
      base: PADS.map((_, i) => find('padbase:' + i)),
      glow: PADS.map((_, i) => find('pad:' + i)),
      bump: BUMPERS.map((_, i) => find('bump:' + i)),
      flag: find('flag'),
    };
    ixCache.set(arena, r);
  }
  return r;
}
