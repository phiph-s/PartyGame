import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Teamkampf: team deathmatch, Rot (−X) gegen Blau (+X), in a compact point-symmetric arena
 * (raised bases with ramps, a central tower, catwalks along both long sides, crates/walls/pillars
 * as cover). Teams alternate by participant index (0,2,4… Rot · 1,3,5… Blau), so with an odd
 * player count Rot has one more player; the smaller team gets more HP (HP × big/small) to keep
 * the kill rates even.
 *
 * Each round plays one special mode, chosen from the seed (encoded in objects[0].tag so server and
 * client agree without extra state): normal (rifle + shotgun, alt switches), snipers only (one-shot
 * headshots, scope on RMB hold) or shotguns only.
 */

export type TdmMode = 'normal' | 'sniper' | 'shotgun';
export const TDM_MODES: TdmMode[] = ['normal', 'sniper', 'shotgun'];
export const TDM_MODE_NAME: Record<TdmMode, string> = {
  normal: 'Normal',
  sniper: 'Nur Scharfschützen',
  shotgun: 'Nur Schrotflinten',
};
export const TDM_MODE_HINT: Record<TdmMode, string> = {
  normal: 'Gewehr + Schrotflinte · Rechtsklick wechselt',
  sniper: 'Kopfschuss = sofort weg · Rechtsklick halten = Zielfernrohr',
  shotgun: 'Nur Schrotflinten · ran an den Gegner!',
};

export const TEAM_NAME = ['Rot', 'Blau'] as const;
export const TEAM_COLOR = ['#ff4d5a', '#3d9bff'] as const;
export const TEAM_COLOR_LIGHT = ['#ffb3b8', '#a9d3ff'] as const;

/** weapon ids: 0 = rifle, 1 = shotgun */
export const W_RIFLE = 0, W_SHOTGUN = 1;

export interface WeaponDef {
  /** seconds between shots */
  cooldown: number;
  range: number;
  pellets: number;
  spread: number;
  body: number;
  head: number;
  /** shotgun: damage multiplier at max range (linear falloff from `falloffStart`) */
  falloffStart: number;
  falloffMin: number;
}

export const TDM = {
  floorY: ARENA_ORIGIN.y + 0.4,
  hx: 21,
  hz: 14,
  baseHp: 100,
  respawn: 2.0,
  protect: 1.6,
  /** time to switch weapons (normal mode) */
  switchTime: 0.28,
  headY: 0.2,
} as const;

/** weapon stats per mode (the sniper mode uses a harder-hitting, slower rifle) */
export function tdmWeapon(mode: TdmMode, w: number): WeaponDef {
  if (w === W_SHOTGUN) {
    return mode === 'shotgun'
      ? { cooldown: 0.72, range: 24, pellets: 9, spread: 0.075, body: 13, head: 17, falloffStart: 7, falloffMin: 0.35 }
      : { cooldown: 0.85, range: 22, pellets: 8, spread: 0.085, body: 12, head: 16, falloffStart: 6, falloffMin: 0.3 };
  }
  return mode === 'sniper'
    ? { cooldown: 1.05, range: 160, pellets: 1, spread: 0, body: 55, head: 1000, falloffStart: 999, falloffMin: 1 }
    : { cooldown: 0.42, range: 120, pellets: 1, spread: 0, body: 26, head: 45, falloffStart: 999, falloffMin: 1 };
}

/** weapons available in a mode (first = start weapon) */
export function tdmLoadout(mode: TdmMode): number[] {
  return mode === 'normal' ? [W_RIFLE, W_SHOTGUN] : mode === 'sniper' ? [W_RIFLE] : [W_SHOTGUN];
}

export function tdmModeOf(arena: ArenaDef): TdmMode {
  const tag = arena.objects[0]?.tag ?? '';
  const m = tag.startsWith('mode:') ? tag.slice(5) : 'normal';
  return (TDM_MODES as string[]).includes(m) ? (m as TdmMode) : 'normal';
}

/** team of a participant (by index in meta.participants) */
export function tdmTeamOf(participants: readonly number[], id: number): number {
  const i = participants.indexOf(id);
  return i < 0 ? 0 : i % 2;
}

export function tdmTeamSizes(participants: readonly number[]): [number, number] {
  const n = participants.length;
  return [Math.ceil(n / 2), Math.floor(n / 2)];
}

/** max HP of a team member: the smaller team gets HP × (big / small) */
export function tdmMaxHp(participants: readonly number[], team: number): number {
  const [a, b] = tdmTeamSizes(participants);
  const mine = team === 0 ? a : b, other = team === 0 ? b : a;
  if (!mine || !other || mine >= other) return TDM.baseHp;
  return Math.round(TDM.baseHp * other / mine);
}

/** kills a team needs to win early */
export function tdmTarget(participants: readonly number[]): number {
  const [a] = tdmTeamSizes(participants);
  return 4 + 3 * Math.max(1, a);
}

/** spawn points of a team (capsule centers), on the raised base */
export function tdmTeamSpawns(team: number): { x: number; y: number; z: number }[] {
  const { x: ox, z: oz } = ARENA_ORIGIN;
  const s = team === 0 ? -1 : 1;
  const y = TDM.floorY + 1.0 + 1.0;
  const out = [];
  for (const dz of [-3.6, -1.2, 1.2, 3.6]) out.push({ x: ox + s * 18.6, y, z: oz + s * dz });
  return out;
}

export const tdm: MinigameDef = {
  info: {
    id: 'tdm',
    name: 'Teamkampf',
    icon: '🔫',
    description: 'Rot gegen Blau! Erledige Gegner für dein Team – das erste Team mit genug Abschüssen gewinnt. Jede Runde mit Spezialmodus.',
    controls: 'WASD laufen · Leertaste springen · Klick schießen · Rechtsklick Waffe/Zielen',
    duration: 75,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x7d3a11);
    const mode = TDM_MODES[Math.floor(rnd() * TDM_MODES.length) % TDM_MODES.length];
    const F = TDM.floorY, HX = TDM.hx, HZ = TDM.hz;
    const objects: ArenaObject[] = [];
    // 0: floor (carries the mode)
    objects.push({ kind: 'box', x: ox, y: oy, z: oz, hx: HX, hy: 0.4, hz: HZ, color: '#d9d2c3', tag: 'mode:' + mode });
    objects.push({ kind: 'box', x: ox, y: oy - 1.3, z: oz, hx: HX - 1, hy: 0.9, hz: HZ - 1, color: '#9b917f', collide: false });
    // floor pattern (deco): a center stripe and team halves
    objects.push({ kind: 'box', x: ox - HX / 2, y: F + 0.006, z: oz, hx: HX / 2 - 0.3, hy: 0.006, hz: HZ - 0.4, color: '#ecdcd6', collide: false });
    objects.push({ kind: 'box', x: ox + HX / 2, y: F + 0.006, z: oz, hx: HX / 2 - 0.3, hy: 0.006, hz: HZ - 0.4, color: '#d6e2ec', collide: false });
    objects.push({ kind: 'box', x: ox, y: F + 0.008, z: oz, hx: 0.2, hy: 0.008, hz: HZ - 0.4, color: '#ffd36e', collide: false });

    /** add an object and its point mirror through the center (fairness) */
    const pair = (o: ArenaObject) => {
      objects.push(o);
      objects.push({ ...o, x: 2 * ox - o.x, z: 2 * oz - o.z, yaw: (o.yaw ?? 0) + Math.PI });
    };
    /** pair with team-specific colors */
    const teamPair = (o: ArenaObject, colors: readonly [string, string]) => {
      objects.push({ ...o, color: colors[0] });
      objects.push({ ...o, color: colors[1], x: 2 * ox - o.x, z: 2 * oz - o.z, yaw: (o.yaw ?? 0) + Math.PI });
    };
    /** ramp from bottom (x0,z0 at height y0) to top (x1,z1 at height y1), top surface exact */
    const ramp = (x0: number, z0: number, y0: number, x1: number, z1: number, y1: number, w: number, color: string): ArenaObject => {
      const L = Math.hypot(x1 - x0, z1 - z0), h = y1 - y0, a = Math.atan2(h, L);
      const t = 0.3, ext = 0.6;
      const len = Math.hypot(L, h) + ext;
      // horizontal unit from top to bottom
      const ux = (x0 - x1) / L, uz = (z0 - z1) / L;
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2;
      // shift center down the slope by ext/2 and below the surface by t/2
      const sh = ext / 2;
      const cx = mx + ux * (Math.cos(a) * sh - Math.sin(a) * t / 2);
      const cz = mz + uz * (Math.cos(a) * sh - Math.sin(a) * t / 2);
      const cy = my - Math.sin(a) * sh - Math.cos(a) * t / 2;
      return { kind: 'box', x: cx, y: cy, z: cz, hx: w / 2, hy: t / 2, hz: len / 2, yaw: Math.atan2(ux, uz), pitch: a, color };
    };

    // --- perimeter walls (visible) + invisible caps so nobody jumps out ---
    const wallC = '#b9ae9a', wallH = 2.2;
    objects.push({ kind: 'box', x: ox, y: F + wallH, z: oz - HZ - 0.3, hx: HX + 0.6, hy: wallH, hz: 0.3, color: wallC });
    objects.push({ kind: 'box', x: ox, y: F + wallH, z: oz + HZ + 0.3, hx: HX + 0.6, hy: wallH, hz: 0.3, color: wallC });
    objects.push({ kind: 'box', x: ox - HX - 0.3, y: F + wallH, z: oz, hx: 0.3, hy: wallH, hz: HZ, color: TEAM_COLOR[0] });
    objects.push({ kind: 'box', x: ox + HX + 0.3, y: F + wallH, z: oz, hx: 0.3, hy: wallH, hz: HZ, color: TEAM_COLOR[1] });
    objects.push({ kind: 'box', x: ox, y: F + 9, z: oz - HZ - 0.3, hx: HX + 0.6, hy: 5, hz: 0.3, color: wallC, visible: false });
    objects.push({ kind: 'box', x: ox, y: F + 9, z: oz + HZ + 0.3, hx: HX + 0.6, hy: 5, hz: 0.3, color: wallC, visible: false });
    objects.push({ kind: 'box', x: ox - HX - 0.3, y: F + 9, z: oz, hx: 0.3, hy: 5, hz: HZ, color: wallC, visible: false });
    objects.push({ kind: 'box', x: ox + HX + 0.3, y: F + 9, z: oz, hx: 0.3, hy: 5, hz: HZ, color: wallC, visible: false });
    // wall caps (deco)
    objects.push({ kind: 'box', x: ox, y: F + wallH * 2 + 0.1, z: oz - HZ - 0.3, hx: HX + 0.8, hy: 0.12, hz: 0.45, color: '#8f8574', collide: false });
    objects.push({ kind: 'box', x: ox, y: F + wallH * 2 + 0.1, z: oz + HZ + 0.3, hx: HX + 0.8, hy: 0.12, hz: 0.45, color: '#8f8574', collide: false });

    // --- team bases: raised platform (1 m) with a ramp in front, back corners with banners ---
    teamPair({ kind: 'box', x: ox - 18.5, y: F + 0.5, z: oz, hx: 2.5, hy: 0.5, hz: 6, color: '' }, TEAM_COLOR);
    teamPair({ kind: 'box', x: ox - 18.5, y: F + 1.01, z: oz, hx: 2.2, hy: 0.01, hz: 5.6, color: '', collide: false }, TEAM_COLOR_LIGHT);
    pair(ramp(ox - 12.6, oz + 2.2, F, ox - 16, oz + 2.2, F + 1.0, 3.2, '#c9c2b4'));
    pair(ramp(ox - 12.6, oz - 3.4, F, ox - 16, oz - 3.4, F + 1.0, 2.4, '#c9c2b4'));
    // base front cover (waist-high wall with a gap in the middle)
    teamPair({ kind: 'box', x: ox - 16.2, y: F + 1.0 + 0.5, z: oz - 0.6, hx: 0.25, hy: 0.5, hz: 0.9, color: '' }, TEAM_COLOR);
    // banner poles
    teamPair({ kind: 'cyl', x: ox - 20.4, y: F + 3.0, z: oz - 5.4, hx: 0.15, hy: 2.0, hz: 0, tess: 6, color: '', collide: false }, ['#7a3a3e', '#2f5680']);
    teamPair({ kind: 'box', x: ox - 20.4, y: F + 4.2, z: oz - 4.6, hx: 0.05, hy: 0.7, hz: 0.7, color: '', collide: false }, TEAM_COLOR);
    teamPair({ kind: 'cyl', x: ox - 20.4, y: F + 3.0, z: oz + 5.4, hx: 0.15, hy: 2.0, hz: 0, tess: 6, color: '', collide: false }, ['#7a3a3e', '#2f5680']);
    teamPair({ kind: 'box', x: ox - 20.4, y: F + 4.2, z: oz + 6.2, hx: 0.05, hy: 0.7, hz: 0.7, color: '', collide: false }, TEAM_COLOR);

    // --- central tower: 6×6 block, 2.4 m high, two ramps (point-symmetric) ---
    const TH = 2.4;
    objects.push({ kind: 'box', x: ox, y: F + TH / 2, z: oz, hx: 3, hy: TH / 2, hz: 3, color: '#a7c7e7' });
    objects.push({ kind: 'box', x: ox, y: F + TH + 0.01, z: oz, hx: 2.8, hy: 0.01, hz: 2.8, color: '#ffe7a8', collide: false });
    pair(ramp(ox - 8.6, oz + 1.7, F, ox - 3, oz + 1.7, F + TH, 2.6, '#8fb6da'));
    // cover crates on the tower
    pair({ kind: 'box', x: ox - 1.9, y: F + TH + 0.45, z: oz - 1.9, hx: 0.6, hy: 0.45, hz: 0.6, color: '#ffb36b' });
    pair({ kind: 'box', x: ox + 0.8, y: F + TH + 0.45, z: oz - 2.2, hx: 0.9, hy: 0.45, hz: 0.25, color: '#ffb36b' });

    // --- catwalks along both long sides (2.6 m), ramp near each team's side ---
    const CH = 2.6;
    pair({ kind: 'box', x: ox + 1, y: F + CH - 0.15, z: oz + 11.6, hx: 8.5, hy: 0.15, hz: 1.5, color: '#9be27a' });
    pair(ramp(ox - 13.8, oz + 11.6, F, ox - 7.5, oz + 11.6, F + CH, 3.0, '#86c966'));
    for (const px of [-3.5, 2.5, 8.5]) pair({ kind: 'cyl', x: ox + px, y: F + (CH - 0.3) / 2, z: oz + 11.6, hx: 0.35, hy: (CH - 0.3) / 2, hz: 0, tess: 6, color: '#7aa35e' });
    // catwalk cover + inner rail
    pair({ kind: 'box', x: ox + 1.5, y: F + CH + 0.45, z: oz + 11.1, hx: 0.6, hy: 0.45, hz: 0.6, color: '#ffd36e' });
    pair({ kind: 'box', x: ox + 6.8, y: F + CH + 0.35, z: oz + 10.25, hx: 1.4, hy: 0.35, hz: 0.12, color: '#6f9b52' });
    pair({ kind: 'box', x: ox - 3.6, y: F + CH + 0.35, z: oz + 10.25, hx: 1.4, hy: 0.35, hz: 0.12, color: '#6f9b52' });

    // --- floor cover (point-symmetric) ---
    const crate = '#f0a35e', crate2 = '#e88c6a', low = '#c3b8a5';
    pair({ kind: 'box', x: ox - 10.5, y: F + 0.6, z: oz - 6.5, hx: 0.6, hy: 0.6, hz: 0.6, color: crate });
    pair({ kind: 'box', x: ox - 9.3, y: F + 0.45, z: oz - 6.9, hx: 0.45, hy: 0.45, hz: 0.45, color: crate2, yaw: 0.4 });
    pair({ kind: 'box', x: ox - 6.5, y: F + 0.5, z: oz + 6.2, hx: 2.2, hy: 0.5, hz: 0.25, color: low });
    pair({ kind: 'box', x: ox - 12, y: F + 1.25, z: oz + 7.2, hx: 0.3, hy: 1.25, hz: 2.0, color: '#b9ae9a' });
    pair({ kind: 'box', x: ox - 12, y: F + 1.25, z: oz + 5.5, hx: 1.4, hy: 1.25, hz: 0.3, color: '#b9ae9a' });
    pair({ kind: 'cyl', x: ox - 5.2, y: F + 2.0, z: oz - 7.6, hx: 0.9, hy: 2.0, hz: 0, tess: 6, color: '#d4a5e8' });
    pair({ kind: 'box', x: ox - 7.2, y: F + 0.5, z: oz - 2.8, hx: 0.25, hy: 0.5, hz: 1.6, color: low });
    pair({ kind: 'box', x: ox - 14.6, y: F + 0.6, z: oz - 9.8, hx: 0.6, hy: 0.6, hz: 0.6, color: crate, yaw: 0.25 });
    pair({ kind: 'box', x: ox - 2.2, y: F + 0.6, z: oz + 7.0, hx: 0.6, hy: 0.6, hz: 0.6, color: crate2 });

    // --- seeded extra crates (more in the shotgun mode: close quarters) ---
    const spots = [[-10.6, 2.6], [-4.5, -4.8], [-15, 9.4], [-8.5, 8.4], [-11, -11.5], [-3.5, 4.6], [-10.8, -3.4], [-5.8, -11.2]];
    const nExtra = mode === 'shotgun' ? 5 : mode === 'sniper' ? 1 : 3;
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
    for (let i = 0; i < nExtra; i++) {
      const [sx, sz] = spots[i];
      const tall = rnd() < 0.4;
      pair({ kind: 'box', x: ox + sx, y: F + (tall ? 0.9 : 0.55), z: oz + sz, hx: 0.55, hy: tall ? 0.9 : 0.55, hz: 0.55, color: tall ? '#7fd1ff' : crate, yaw: rnd() * 0.8 });
    }

    // spectator balcony above the long side
    objects.push({ kind: 'box', x: ox, y: oy + 10, z: oz - HZ - 6, hx: 6, hy: 0.3, hz: 2.2, color: '#c9c2b4', tag: 'spectator' });

    // spawns: participant i -> team i % 2 (alternating red/blue)
    const red = tdmTeamSpawns(0), blue = tdmTeamSpawns(1);
    const spawns = [];
    for (let i = 0; i < 4; i++) spawns.push(red[i], blue[i]);
    return { objects, spawns, spectator: { x: ox, y: oy + 11.5, z: oz - HZ - 6 }, killY: oy - 10 };
  },
};
