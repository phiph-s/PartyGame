import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Simon sagt: a big board shows commands. Only commands that start with exactly
 * "Simon sagt:" must be obeyed; obeying any other command is wrong. Who fails drops
 * through a trapdoor. Last one standing wins.
 */

export const SIMON = {
  duration: 60,
  platformR: 12,
  /** colour zones on the floor */
  zoneR: 2.7,
  zoneRing: 7,
  /** board centre (relative to origin) */
  boardZ: -16.5,
  boardY: 5.6,
  boardW: 17,
  boardH: 7.6,
  /** first command after GO */
  firstAt: 1.5,
  /** result display after each window */
  resultTime: 1.0,
  /** pause shrinks from .. to */
  pauseStart: 0.8,
  pauseEnd: 0.4,
  /** thresholds */
  jumpVy: 3,
  runSpeed: 3.5,
  standSpeed: 1.4,
  lookPitch: 0.5,
  turnDot: -0.25,
  /** grace before "don't do it" / "stand still" checks begin */
  grace: 0.7,
} as const;

export const ZONES = [
  { name: 'Rot', color: '#ff5a5f', css: '#ff6b70' },
  { name: 'Blau', color: '#4f8cff', css: '#6aa0ff' },
  { name: 'Grün', color: '#59d36b', css: '#6fe07f' },
  { name: 'Gelb', color: '#ffd34e', css: '#ffd34e' },
] as const;

export type SimonCmd = 'jump' | 'stand' | 'run' | 'zone' | 'up' | 'down' | 'turn';

/** zone centre (x, z) for zone k */
export function zoneCenter(k: number): { x: number; z: number } {
  const a = Math.PI / 4 + (k * Math.PI) / 2;
  return { x: ARENA_ORIGIN.x + Math.sin(a) * SIMON.zoneRing, z: ARENA_ORIGIN.z + Math.cos(a) * SIMON.zoneRing };
}

/** what the board says (without the prefix) */
export function simonText(c: SimonCmd, arg: number): string {
  switch (c) {
    case 'jump': return 'Springt!';
    case 'stand': return 'Bleibt stehen!';
    case 'run': return 'Lauft!';
    case 'zone': return `Auf ${ZONES[arg]?.name ?? '?'}!`;
    case 'up': return 'Schaut nach oben!';
    case 'down': return 'Schaut nach unten!';
    case 'turn': return 'Dreht euch um!';
  }
}

/** trick prefixes (not exactly "Simon sagt:") */
export const FAKE_PREFIX = ['', '', 'Simon meint:', 'Simone sagt:', 'Simon sagte:', 'Bitte:'];

/**
 * Public state. ph: 'wait' (before the first command) | 'cmd' (window open) | 'res' (results),
 * i = command number, c/a = command + argument, p = prefix ('Simon sagt:' or a trick prefix / ''),
 * s = Simon really said it, t0/t1 = window (play time), f = who failed the last command,
 * m = mercy (everybody failed, nobody out).
 */
export interface SimonState { ph: 'wait' | 'cmd' | 'res'; i: number; c: SimonCmd; a: number; p: string; s: boolean; t0: number; t1: number; f: number[]; m: boolean }

export const simon: MinigameDef = {
  info: {
    id: 'simon',
    name: 'Simon sagt',
    icon: '🗣️',
    description: 'Mach nur, was mit „Simon sagt:“ beginnt – alles andere ist eine Falle! Springen, stehen bleiben, laufen, Farbfeld, nach oben/unten schauen, umdrehen. Wer patzt, fällt durch die Falltür.',
    controls: 'WASD laufen · Leertaste springen · Maus schauen (oben/unten, umdrehen = weg von der Tafel)',
    duration: SIMON.duration,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed);
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const M = SIMON;
    const objects: ArenaObject[] = [];
    const add = (o: ArenaObject) => { objects.push(o); return objects.length - 1; };

    // main platform: octagon with a trim ring
    add({ kind: 'cyl', x: ox, y: oy - 0.6, z: oz, hx: M.platformR + 0.6, hy: 0.6, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#c9c2b4' });
    add({ kind: 'cyl', x: ox, y: oy - 1.6, z: oz, hx: M.platformR - 1, hy: 0.4, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#a79f92', collide: false });
    add({ kind: 'cyl', x: ox, y: oy + 0.005, z: oz, hx: M.platformR, hy: 0.01, hz: 0, tess: 8, yaw: Math.PI / 8, color: '#fff4e0', collide: false });
    // checker tiles for movement reference
    for (let gx = -4; gx <= 4; gx++) {
      for (let gz = -4; gz <= 4; gz++) {
        if ((gx + gz) % 2 === 0) continue;
        const x = gx * 2.4, z = gz * 2.4;
        if (Math.hypot(x, z) > M.platformR - 1.6) continue;
        add({ kind: 'box', x: ox + x, y: oy + 0.02, z: oz + z, hx: 1.2, hy: 0.01, hz: 1.2, color: '#efe4cf', collide: false });
      }
    }
    // colour zones (decor, the server checks positions)
    ZONES.forEach((zn, k) => {
      const c = zoneCenter(k);
      add({ kind: 'cyl', x: c.x, y: oy + 0.04, z: c.z, hx: M.zoneR + 0.18, hy: 0.02, hz: 0, tess: 6, color: '#ffffff', collide: false, tag: 'zoneRim:' + k });
      add({ kind: 'cyl', x: c.x, y: oy + 0.06, z: c.z, hx: M.zoneR, hy: 0.02, hz: 0, tess: 6, color: zn.color, collide: false, tag: 'zone:' + k });
    });
    // low rim around the edge (visible stones + an invisible fence so nobody slips off by accident)
    for (let k = 0; k < 8; k++) {
      const b = (k / 8) * Math.PI * 2 + Math.PI / 8;
      const r = (M.platformR + 0.35) * Math.cos(Math.PI / 8);
      const len = (M.platformR + 0.35) * Math.sin(Math.PI / 8);
      add({ kind: 'box', x: ox + Math.sin(b) * r, y: oy + 0.25, z: oz + Math.cos(b) * r, hx: len, hy: 0.25, hz: 0.25, yaw: b, color: ZONES[k % 4].color, collide: false });
      add({ kind: 'box', x: ox + Math.sin(b) * (r + 0.1), y: oy + 1.5, z: oz + Math.cos(b) * (r + 0.1), hx: len + 0.3, hy: 1.5, hz: 0.15, yaw: b, color: '#ffffff', visible: false });
    }

    // the board: two legs, a frame (the client draws the screen on its front)
    const bz = oz + M.boardZ, by = oy + M.boardY;
    add({ kind: 'box', x: ox, y: by, z: bz - 0.25, hx: M.boardW / 2 + 0.5, hy: M.boardH / 2 + 0.5, hz: 0.25, color: '#5b6cd6', collide: false });
    add({ kind: 'box', x: ox, y: by + M.boardH / 2 + 0.75, z: bz - 0.25, hx: M.boardW / 2 - 1, hy: 0.3, hz: 0.35, color: '#ffd36e', collide: false });
    for (const s of [-1, 1]) {
      add({ kind: 'box', x: ox + s * (M.boardW / 2 - 1.5), y: oy - 2, z: bz - 0.4, hx: 0.4, hy: (M.boardY - M.boardH / 2) / 2 + 2.6, hz: 0.4, color: '#7f8cff', collide: false });
      // loudspeakers
      add({ kind: 'cyl', x: ox + s * (M.boardW / 2 + 1.6), y: by + 1.2, z: bz - 0.2, hx: 0.9, hy: 1.3, hz: 0, tess: 6, color: '#3a3f58', collide: false });
      add({ kind: 'cyl', x: ox + s * (M.boardW / 2 + 1.6), y: by + 1.2, z: bz + 0.5, hx: 0.55, hy: 0.06, hz: 0, tess: 8, color: '#ffd36e', collide: false });
    }

    // balloons far above (something to look up at)
    for (let i = 0; i < 9; i++) {
      const a = rnd() * Math.PI * 2, r = rnd() * 9;
      const x = ox + Math.sin(a) * r, z = oz + Math.cos(a) * r, y = oy + 14 + rnd() * 6;
      add({ kind: 'cyl', x, y, z, hx: 0.8, hy: 0.95, hz: 0, tess: 7, color: ZONES[i % 4].color, collide: false });
      add({ kind: 'cyl', x, y: y - 2, z, hx: 0.03, hy: 1.1, hz: 0, tess: 4, color: '#ffffff', collide: false });
    }

    // spectator balcony behind the players
    add({ kind: 'box', x: ox, y: oy + 3.5, z: oz + 17, hx: 4, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    add({ kind: 'box', x: ox, y: oy + 4.6, z: oz + 18.9, hx: 4, hy: 0.8, hz: 0.1, color: '#ffffff', visible: false });
    add({ kind: 'box', x: ox, y: oy + 4.6, z: oz + 15.1, hx: 4, hy: 0.8, hz: 0.1, color: '#ffffff', visible: false });
    add({ kind: 'box', x: ox - 3.9, y: oy + 4.6, z: oz + 17, hx: 0.1, hy: 0.8, hz: 2, color: '#ffffff', visible: false });
    add({ kind: 'box', x: ox + 3.9, y: oy + 4.6, z: oz + 17, hx: 0.1, hy: 0.8, hz: 2, color: '#ffffff', visible: false });

    // spawns: two rows facing the board, in the neutral middle
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const row = i % 2, col = i >> 1;
      spawns.push({ x: ox + (col - 1.5) * 1.8 + (row ? 0.9 : -0.45), y: oy + 1.2, z: oz - 0.9 + row * 1.8 });
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 5, z: oz + 17 }, killY: oy - 9, spawnYaw: Math.PI };
  },
};
