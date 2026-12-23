import { seeded, type ArenaDef, type MinigameDef } from './types.ts';
import { GUN_CONTROLS } from './guns.ts';
import { buildFestung, buildHafen, DM_FLOOR, DM_MAPS } from './dm-maps.ts';

/*
 * Deathmatch: everyone against everyone in one of two large arenas with mounted guns (./dm-maps.ts,
 * picked by the seed). Rifle + shotgun + MG, respawn after 2 s away from the others.
 */

export const DM = {
  floorY: DM_FLOOR,
  hp: 100,
  respawn: 2.0,
  protect: 1.6,
} as const;

/** kills needed to win early */
export function dmTarget(n: number): number {
  return Math.min(15, 5 + 2 * Math.max(1, n));
}

export const dm: MinigameDef = {
  info: {
    id: 'dm',
    name: 'Deathmatch',
    icon: '💀',
    description: 'Jeder gegen jeden in großen Arenen – mit Geschützen zum Selberbedienen! Wer zuerst genug Abschüsse hat oder am Ende die meisten, gewinnt.',
    controls: `${GUN_CONTROLS} · {E|X} Geschütz bedienen`,
    duration: 100,
  },

  buildArena(seed: number): ArenaDef {
    const rnd = seeded(seed ^ 0x5d1a77);
    const map = DM_MAPS[Math.floor(rnd() * DM_MAPS.length) % DM_MAPS.length];
    return map === 'hafen' ? buildHafen(rnd) : buildFestung(rnd);
  },
};
