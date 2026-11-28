import { ARENA_ORIGIN, type MinigameDef } from './types.ts';

// PLACEHOLDER — to be implemented (see MINIGAMES.md).
export const snowball: MinigameDef = {
  info: {
    id: 'snowball',
    name: 'Schneeballschlacht',
    icon: '❄️',
    description: 'Noch nicht gebaut – Platzhalter.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 20,
  },
  buildArena() {
    const { x, y, z } = ARENA_ORIGIN;
    return {
      objects: [{ kind: 'box', x, y, z, hx: 8, hy: 0.4, hz: 8, color: '#c9c2b4' }],
      spawns: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: x + Math.cos(i * 0.785) * 4, y: y + 1.5, z: z + Math.sin(i * 0.785) * 4 })),
      spectator: { x, y: y + 1.5, z: z + 6 },
      killY: y - 10,
    };
  },
};
