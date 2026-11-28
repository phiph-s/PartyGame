import { ARENA_ORIGIN, type ArenaDef, type MinigameDef } from './types.ts';

/* Turbo-Zeitfahren: PLACEHOLDER (being built). */

export const timetrial: MinigameDef = {
  info: {
    id: 'timetrial',
    name: 'Turbo-Zeitfahren',
    icon: '🏁',
    description: 'Platzhalter: Arcade-Zeitfahren mit Boost-Pads und Loopings.',
    controls: 'WASD laufen · Leertaste springen',
    duration: 30,
  },

  buildArena(): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 5, y: oy + 1.5, z: oz + Math.sin(a) * 5 });
    }
    return {
      objects: [
        { kind: 'box', x: ox, y: oy, z: oz, hx: 10, hy: 0.3, hz: 10, color: '#9be27a' },
        { kind: 'box', x: ox, y: oy + 6, z: oz - 16, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' },
      ],
      spawns,
      spectator: { x: ox, y: oy + 7.5, z: oz - 16 },
      killY: oy - 10,
    };
  },
};
