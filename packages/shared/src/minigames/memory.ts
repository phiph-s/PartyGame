import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Merk-Pfad: a bridge of 8 rows with 3 pads each, only one pad per row holds. The safe path is
 * shown once at the start, then everyone runs. Fake pads drop (and stay gone), fallers restart.
 */

export const MEM = {
  rows: 8,
  lanes: 3,
  /** half size of a pad */
  pad: 1.0,
  /** lateral pitch / row pitch (pad size + gap) */
  lanePitch: 2.4,
  rowPitch: 2.4,
  /** z of the first row's center (relative to origin) */
  firstRowZ: -8.4,
  /** start / goal platforms */
  platHx: 4.6,
  platHz: 2.6,
  /** show phase: delay before the first row lights up, time per row, linger of each light */
  showDelay: 1.0,
  showStep: 0.6,
  showLinger: 0.9,
  /** pause after the last row before the wall drops */
  showTail: 0.9,
} as const;

/** time (play seconds) when the run starts */
export const MEM_GO = MEM.showDelay + MEM.rows * MEM.showStep + MEM.showTail;

export const memRowZ = (r: number) => ARENA_ORIGIN.z + MEM.firstRowZ + r * MEM.rowPitch;
export const memLaneX = (l: number) => ARENA_ORIGIN.x + (l - 1) * MEM.lanePitch;
/** start platform center z, goal platform center z */
export const memStartZ = () => memRowZ(0) - MEM.pad - 0.4 - MEM.platHz;
export const memGoalZ = () => memRowZ(MEM.rows - 1) + MEM.pad + 0.4 + MEM.platHz;

const PAD_COLORS = ['#ffe2b8', '#d4ecff', '#dff7cf', '#f3dcff'];

export const memory: MinigameDef = {
  info: {
    id: 'memory',
    name: 'Merk-Pfad',
    icon: '🧠',
    description: 'Merk dir, welche Platten aufleuchten – nur die tragen dich. Lauf als Erste·r über die Brücke ins Ziel!',
    controls: 'WASD laufen · Leertaste springen',
    duration: 60,
  },

  buildArena(seed: number): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed);
    const objects: ArenaObject[] = [];
    // pads: index = row * 3 + lane (0..23)
    for (let r = 0; r < MEM.rows; r++) {
      for (let l = 0; l < MEM.lanes; l++) {
        objects.push({
          kind: 'box', x: memLaneX(l), y: oy, z: memRowZ(r), hx: MEM.pad, hy: 0.22, hz: MEM.pad,
          color: PAD_COLORS[r % PAD_COLORS.length], tag: `pad:${r}:${l}`,
        });
      }
    }
    const sz = memStartZ(), gz = memGoalZ();
    // start + goal platforms
    objects.push({ kind: 'box', x: ox, y: oy - 0.1, z: sz, hx: MEM.platHx, hy: 0.32, hz: MEM.platHz, color: '#7fd1ff', tag: 'start' });
    objects.push({ kind: 'box', x: ox, y: oy - 0.1, z: gz, hx: MEM.platHx, hy: 0.32, hz: MEM.platHz, color: '#9be27a', tag: 'goal' });
    // invisible wall holding everyone on the start platform during the show
    objects.push({ kind: 'box', x: ox, y: oy + 1.8, z: sz + MEM.platHz - 0.1, hx: MEM.platHx, hy: 1.6, hz: 0.12, color: '#ffffff', visible: false, tag: 'wall' });
    // back walls so nobody falls off behind the start / goal by accident
    objects.push({ kind: 'box', x: ox, y: oy + 1.2, z: sz - MEM.platHz - 0.2, hx: MEM.platHx + 0.2, hy: 1.0, hz: 0.2, color: '#5aa9d6', tag: 'rail' });
    objects.push({ kind: 'box', x: ox, y: oy + 1.2, z: gz + MEM.platHz + 0.2, hx: MEM.platHx + 0.2, hy: 1.0, hz: 0.2, color: '#6fbf52', tag: 'rail' });
    // gate arches at start and goal
    for (const [z, col] of [[sz + MEM.platHz - 0.4, '#ffd36e'], [gz - MEM.platHz + 0.4, '#ff9f80']] as const) {
      for (const s of [-1, 1]) objects.push({ kind: 'cyl', x: ox + s * (MEM.platHx - 0.4), y: oy + 2.2, z, hx: 0.35, hy: 2, hz: 0, tess: 8, color: col, tag: 'gate' });
      objects.push({ kind: 'box', x: ox, y: oy + 4.45, z, hx: MEM.platHx, hy: 0.3, hz: 0.35, color: col, tag: 'gate' });
    }
    // decorative support pillars under the bridge (no collision) and floating lanterns along the sides
    for (let r = 0; r < MEM.rows; r += 2) {
      for (const s of [-1, 1]) {
        objects.push({ kind: 'cyl', x: ox + s * (MEM.lanePitch + MEM.pad + 0.9), y: oy - 3.1, z: memRowZ(r) + MEM.rowPitch / 2, hx: 0.35, hy: 3.5, hz: 0, tess: 6, color: '#b8ae9c', collide: false, tag: 'deco' });
        objects.push({ kind: 'box', x: ox + s * (MEM.lanePitch + MEM.pad + 0.9), y: oy + 1.0 + rnd() * 0.15, z: memRowZ(r) + MEM.rowPitch / 2, hx: 0.3, hy: 0.3, hz: 0.3, yaw: Math.PI / 4, color: ['#ff9f80', '#ffd36e', '#c98bff', '#7fd1ff'][(r / 2 + (s > 0 ? 1 : 0)) % 4], collide: false, tag: 'deco' });
      }
    }
    // invisible kinematic dummy: makes the framework refresh the physics world every tick, so
    // ctx.setObject() on/off takes effect for collision immediately (see animate below)
    objects.push({ kind: 'box', x: ox, y: oy - 30, z: oz, hx: 0.1, hy: 0.1, hz: 0.1, color: '#000000', visible: false, collide: false, kinematic: true, tag: 'sync' });
    // spectator balcony beside the bridge
    objects.push({ kind: 'box', x: ox - 11, y: oy + 4, z: oz, hx: 2.2, hy: 0.3, hz: 4, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      spawns.push({ x: ox + (-3.3 + (i % 4) * 2.2), y: oy + 1.6, z: sz + (i < 4 ? 0.6 : -1.3) });
    }
    return { objects, spawns, spectator: { x: ox - 11, y: oy + 5.5, z: oz }, killY: oy - 8, spawnYaw: 0 };
  },

  /** no-op: only there so the framework steps the physics world each tick (setObject needs that) */
  animate() {},
};
