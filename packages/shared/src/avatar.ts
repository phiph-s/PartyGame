import { PLAYER_COLORS } from './constants.ts';

/*
 * Cosmetic look of a player's figure: color (unique per room) plus one part per slot.
 * Purely visual, hit boxes never change. The server validates and hands it out with the roster.
 */

const NAMES = ['Rot', 'Blau', 'Gelb', 'Grün', 'Lila', 'Orange', 'Türkis', 'Pink'];
export const AVATAR_COLORS: readonly { name: string; hex: string }[] = [
  ...PLAYER_COLORS.map((hex, i) => ({ name: NAMES[i], hex })),
  { name: 'Limette', hex: '#b9e62f' },
  { name: 'Weiß', hex: '#eef1f7' },
  { name: 'Schoko', hex: '#a8663a' },
  { name: 'Graphit', hex: '#76809d' },
];

export const AVATAR_SLOTS = ['top', 'hat', 'glasses', 'face', 'back'] as const;
export type AvatarSlot = typeof AVATAR_SLOTS[number];

export const SLOT_NAMES: Record<AvatarSlot, string> = { top: 'Oberteil', hat: 'Hut', glasses: 'Brille', face: 'Gesicht', back: 'Rücken' };

/** first entry of every slot is the default */
export const AVATAR_PARTS = {
  top: {
    classic: 'Klassisch', stripes: 'Ringelshirt', jersey: 'Trikot', hoodie: 'Kapuzenpulli', overalls: 'Latzhose', suit: 'Anzug',
    hawaii: 'Hawaiihemd', dress: 'Kleid', hero: 'Superheld', knight: 'Rüstung', robot: 'Roboter',
  },
  hat: {
    none: 'Ohne', cap: 'Basecap', beanie: 'Bommelmütze', tophat: 'Zylinder', party: 'Partyhut', crown: 'Krone', cowboy: 'Cowboyhut',
    wizard: 'Zauberhut', viking: 'Wikingerhelm', propeller: 'Propellerkappe', chef: 'Kochmütze', headphones: 'Kopfhörer', bunny: 'Hasenohren', flowers: 'Blumenkranz',
  },
  glasses: {
    none: 'Ohne', round: 'Nickelbrille', shades: 'Sonnenbrille', nerd: 'Hornbrille', star: 'Sternenbrille', monocle: 'Monokel',
    diver: 'Taucherbrille', visor: 'Cyber-Visier', eyepatch: 'Augenklappe',
  },
  face: {
    none: 'Ohne', mustache: 'Schnurrbart', beard: 'Vollbart', clown: 'Clownsnase', beak: 'Entenschnabel', pig: 'Schweinenase', blush: 'Rote Backen',
  },
  back: {
    none: 'Ohne', backpack: 'Rucksack', cape: 'Umhang', wings: 'Flügel', jetpack: 'Jetpack', shell: 'Panzer', surfboard: 'Surfbrett',
  },
} as const satisfies Record<AvatarSlot, Record<string, string>>;

export interface AvatarLook {
  /** index into AVATAR_COLORS */
  color: number;
  top: string;
  hat: string;
  glasses: string;
  face: string;
  back: string;
}

export const partIds = (slot: AvatarSlot): string[] => Object.keys(AVATAR_PARTS[slot]);
export const partName = (slot: AvatarSlot, id: string): string => (AVATAR_PARTS[slot] as Record<string, string>)[id] ?? id;

export function defaultLook(color = 0): AvatarLook {
  return { color, top: 'classic', hat: 'none', glasses: 'none', face: 'none', back: 'none' };
}

const isColor = (c: unknown): c is number => Number.isInteger(c) && (c as number) >= 0 && (c as number) < AVATAR_COLORS.length;

/** Keep only the valid fields of an untrusted look (network, storage). */
export function sanitizeLook(raw: unknown): Partial<AvatarLook> {
  const out: Partial<AvatarLook> = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (isColor(r.color)) out.color = r.color;
  for (const slot of AVATAR_SLOTS) {
    const v = r[slot];
    if (typeof v === 'string' && Object.hasOwn(AVATAR_PARTS[slot], v)) out[slot] = v;
  }
  return out;
}

/**
 * The color a player gets: the wanted one if nobody else has it, else `keep` (what they had),
 * else the first free one starting at their slot.
 */
export function freeColor(wanted: number | undefined, taken: ReadonlySet<number>, slot: number, keep?: number): number {
  for (const c of [wanted, keep]) if (c !== undefined && isColor(c) && !taken.has(c)) return c;
  for (let i = 0; i < AVATAR_COLORS.length; i++) {
    const c = (slot + i) % AVATAR_COLORS.length;
    if (!taken.has(c)) return c;
  }
  return slot % AVATAR_COLORS.length;
}
