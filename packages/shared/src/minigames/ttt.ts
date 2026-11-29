import { ARENA_ORIGIN, type ArenaDef, type MinigameDef } from './types.ts';

/* Verräter: PLACEHOLDER (being built). */

export const ttt: MinigameDef = {
  info: { id: 'ttt', name: 'Verräter', icon: '🕵️', description: 'Platzhalter: Unter euch sind Verräter.', controls: 'WASD laufen', duration: 30 },
  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const spawns = Array.from({ length: 8 }, (_, i) => ({ x: ox + Math.cos(i / 8 * Math.PI * 2) * 5, y: oy + 1.5, z: oz + Math.sin(i / 8 * Math.PI * 2) * 5 }));
    return {
      objects: [
        { kind: 'box', x: ox, y: oy, z: oz, hx: 10, hy: 0.3, hz: 10, color: '#9be27a' },
        { kind: 'box', x: ox, y: oy + 6, z: oz - 16, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' },
      ],
      spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 16 }, killY: oy - 10,
    };
  },
};
