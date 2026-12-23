import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from './movement.ts';

/*
 * Board items. Used in your own turn before rolling, one per turn, max 4 carried.
 * Normal items: item tiles (random), shop tiles, minigame wins.
 * Special items (`special: true`): only from the one 'special' board tile that names them.
 */

export type NormalItemId = 'shotgun' | 'rifle' | 'magnet' | 'doubleDice' | 'trap'
  | 'grenade' | 'turbo' | 'medkit' | 'tornado' | 'boomerang' | 'mgChoice' | 'rocket' | 'roam' | 'radio';
export type SpecialItemId = 'trophyWarp' | 'swapper' | 'thief' | 'meteor' | 'tripleDice' | 'shield';
export type ItemId = NormalItemId | SpecialItemId;
export type AimKind = 'none' | 'ray' | 'tile';

export interface ItemDef {
  id: ItemId;
  name: string;
  icon: string;
  /** shop price (special items are never sold) */
  price: number;
  aim: AimKind;
  desc: string;
  /** only obtainable from its special board tile */
  special?: boolean;
}

export const ITEMS: Record<ItemId, ItemDef> = {
  shotgun: { id: 'shotgun', name: 'Schrotflinte', icon: '💥', price: 9, aim: 'ray', desc: 'Kurze Distanz. Alle Kugeln = volles Leben weg.' },
  rifle: { id: 'rifle', name: 'Gewehr', icon: '🎯', price: 7, aim: 'ray', desc: 'Trifft über die ganze Karte. 10 Schaden, Kopftreffer 15.' },
  magnet: { id: 'magnet', name: 'Münzmagnet', icon: '🧲', price: 6, aim: 'ray', desc: 'Klaut Münzen. Je näher, desto mehr.' },
  doubleDice: { id: 'doubleDice', name: 'Doppelwürfel', icon: '🎲', price: 5, aim: 'none', desc: 'Dieser Zug mit zwei Würfeln.' },
  trap: { id: 'trap', name: 'Falle', icon: '🪤', price: 4, aim: 'tile', desc: 'Auf ein Feld legen. Wer landet, verliert Leben.' },
  grenade: { id: 'grenade', name: 'Granate', icon: '💣', price: 8, aim: 'tile', desc: 'Im Bogen auf ein Feld werfen. Bis 16 Schaden im Umkreis.' },
  turbo: { id: 'turbo', name: 'Turbo-Schuhe', icon: '👟', price: 5, aim: 'none', desc: '+3 Felder auf diesen Wurf.' },
  medkit: { id: 'medkit', name: 'Medikit', icon: '🩹', price: 4, aim: 'none', desc: 'Heilt 15 Leben.' },
  tornado: { id: 'tornado', name: 'Tornado', icon: '🌪️', price: 6, aim: 'none', desc: 'Weht die Trophäe auf ein anderes Feld.' },
  boomerang: { id: 'boomerang', name: 'Bumerang', icon: '🪃', price: 7, aim: 'ray', desc: 'Fliegt durch alle durch und zurück. Klaut je 4 🪙 hin und zurück.' },
  mgChoice: { id: 'mgChoice', name: 'Spielwahl', icon: '🎮', price: 5, aim: 'none', desc: 'Du bestimmst das nächste Minigame (Wahl aus 3).' },
  roam: { id: 'roam', name: 'Streifzug', icon: '🧭', price: 6, aim: 'none', desc: 'Lauf 20 s frei über die Insel und setz von dort noch ein Item ein. Danach zurück aufs Feld.' },
  rocket: { id: 'rocket', name: 'Boostrakete', icon: '🚀', price: 8, aim: 'none', desc: 'Schießt dich bis zu 6 Felder auf dem kürzesten Weg Richtung Trophäe.' },
  radio: { id: 'radio', name: 'Kofferradio', icon: '📻', price: 3, aim: 'none', desc: 'Dreh am Senderrad: Die ganze Insel hört deinen Sender.' },
  // ---- special items (one board tile each) ----
  trophyWarp: { id: 'trophyWarp', name: 'Trophäen-Portal', icon: '🌀', price: 0, aim: 'none', special: true, desc: 'Teleport direkt vor die Trophäe.' },
  swapper: { id: 'swapper', name: 'Platztausch', icon: '🔄', price: 0, aim: 'ray', special: true, desc: 'Ziele auf jemanden: ihr tauscht die Plätze.' },
  thief: { id: 'thief', name: 'Langfinger', icon: '🧤', price: 0, aim: 'ray', special: true, desc: 'Ziele auf jemanden: klaut ein zufälliges Item.' },
  meteor: { id: 'meteor', name: 'Meteorschauer', icon: '☄️', price: 0, aim: 'tile', special: true, desc: 'Meteore auf ein Feld + Nachbarn. 15 / 10 Schaden.' },
  tripleDice: { id: 'tripleDice', name: 'Dreifachwürfel', icon: '🎰', price: 0, aim: 'none', special: true, desc: 'Dieser Zug mit drei Würfeln.' },
  shield: { id: 'shield', name: 'Schutzschild', icon: '🛡️', price: 0, aim: 'none', special: true, desc: 'Bis zum nächsten Zug immun gegen Schaden, Klauen, Tausch, Fallen.' },
};
export const ALL_ITEM_IDS = Object.keys(ITEMS) as ItemId[];
/** normal items: random drops, shop offers, minigame prizes */
export const ITEM_IDS = ALL_ITEM_IDS.filter((i) => !ITEMS[i].special) as NormalItemId[];
export const SPECIAL_ITEM_IDS = ALL_ITEM_IDS.filter((i) => ITEMS[i].special) as SpecialItemId[];
export const isItemId = (s: unknown): s is ItemId => typeof s === 'string' && Object.prototype.hasOwnProperty.call(ITEMS, s);
export const isSpecialItem = (s: unknown): s is SpecialItemId => isItemId(s) && !!ITEMS[s].special;

export const ITEM_RULES = {
  maxItems: 4,
  shotgun: { pellets: 6, spreadRad: 0.085, range: 22, damagePerPellet: 5 }, // 6 x 5 = 30 = full HP
  rifle: { range: 300, damage: 10, headshot: 15 },
  /** hit point this far above the capsule center counts as a head hit (figure head starts at ~+0.05) */
  headY: 0.2,
  magnet: { range: 200, maxSteal: 12, falloffDist: 70 }, // steal = maxSteal * (1 - d / falloffDist), at least 1
  trap: { range: 40, damage: 10, ownerReward: 4 },
  /** damage = maxDamage at the center, falling to minDamage at the radius */
  grenade: { range: 34, radius: 4.5, maxDamage: 16, minDamage: 6 },
  turbo: { bonus: 3 },
  medkit: { heal: 15 },
  /** pierces everyone along the line; steals `steal` coins from each on the way out and again on the way back */
  boomerang: { range: 26, width: 0.55, steal: 4 },
  swapper: { range: 300 },
  thief: { range: 300 },
  meteor: { range: 90, centerDamage: 15, ringDamage: 10, fall: 1.3 },
  /** relative chance on item tiles */
  tileWeights: {
    shotgun: 2, rifle: 3, magnet: 3, doubleDice: 3, trap: 3,
    grenade: 2, turbo: 3, medkit: 3, tornado: 1, boomerang: 2, mgChoice: 2, rocket: 2, roam: 2, radio: 2,
  } as Record<NormalItemId, number>,
  /** Boostrakete: tiles flown along the shortest path to the trophy (stops in front of it) */
  rocket: { tiles: 6 },
  /** Streifzug: free walking time; using one more item (or Q / B, or the time) ends it back on the tile */
  roam: { seconds: 20 },
  shopOffers: 3,
} as const;

/** Aim range of an item in meters (0 = no aiming). */
export function itemRange(id: ItemId): number {
  switch (id) {
    case 'shotgun': return ITEM_RULES.shotgun.range;
    case 'rifle': return ITEM_RULES.rifle.range;
    case 'magnet': return ITEM_RULES.magnet.range;
    case 'trap': return ITEM_RULES.trap.range;
    case 'grenade': return ITEM_RULES.grenade.range;
    case 'boomerang': return ITEM_RULES.boomerang.range;
    case 'swapper': return ITEM_RULES.swapper.range;
    case 'thief': return ITEM_RULES.thief.range;
    case 'meteor': return ITEM_RULES.meteor.range;
    default: return 0;
  }
}

export function magnetSteal(dist: number): number {
  const m = ITEM_RULES.magnet;
  return Math.max(1, Math.round(m.maxSteal * Math.max(0, 1 - dist / m.falloffDist)));
}

export function grenadeDamage(dist: number): number {
  const g = ITEM_RULES.grenade;
  if (dist > g.radius) return 0;
  return Math.round(g.maxDamage - (g.maxDamage - g.minDamage) * (dist / g.radius));
}

/** Board neighbours of a tile (both directions over the graph), without the tile itself and the graveyard. */
export function tileNeighbours(board: { nodes: { id: number; next: number[]; type: string }[] }, id: number): number[] {
  const out = new Set<number>(board.nodes[id]?.next ?? []);
  for (const n of board.nodes) if (n.next.includes(id)) out.add(n.id);
  out.delete(id);
  return [...out].filter((t) => board.nodes[t]?.type !== 'graveyard');
}

/**
 * Thrown-object arc (grenade): duration grows with distance, the apex sits above both ends.
 * Server and client use the same function, so the predicted arc is exactly what flies.
 */
export function throwArc(from: Vec3, to: Vec3): { dur: number; at: (u: number) => Vec3 } {
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  const dur = 0.55 + dist * 0.028;
  const peak = 1.2 + dist * 0.22 + Math.max(0, to.y - from.y);
  return {
    dur,
    at: (u) => ({
      x: from.x + (to.x - from.x) * u,
      y: from.y + (to.y - from.y) * u + 4 * peak * u * (1 - u),
      z: from.z + (to.z - from.z) * u,
    }),
  };
}

export function randomItem(rnd: () => number): NormalItemId {
  const w = ITEM_RULES.tileWeights;
  let total = 0;
  for (const id of ITEM_IDS) total += w[id];
  let r = rnd() * total;
  for (const id of ITEM_IDS) { r -= w[id]; if (r <= 0) return id; }
  return ITEM_IDS[0];
}

export interface Vec3 { x: number; y: number; z: number }

/**
 * Ray vs. vertical character capsule (center c). Returns distance along the ray or -1.
 * Done analytically: character colliders are moved kinematically without stepping the
 * physics world, so broad-phase queries would see stale positions.
 */
export function rayCapsule(o: Vec3, d: Vec3, c: Vec3, radius = CAPSULE_RADIUS, halfHeight = CAPSULE_HALF_HEIGHT): number {
  // closest points between the ray (o + t d) and the segment (c + s*up), s in [-hh, hh]
  const wx = o.x - c.x, wy = o.y - c.y, wz = o.z - c.z;
  const b = d.y; // dot(d, up)
  const dd = wx * d.x + wy * d.y + wz * d.z;
  const e = wy; // dot(w, up)
  const denom = 1 - b * b;
  let t: number, s: number;
  if (denom < 1e-6) { t = 0; s = e; }
  else { t = (b * e - dd) / denom; s = (e - b * dd) / denom; }
  s = Math.max(-halfHeight, Math.min(halfHeight, s));
  // re-solve t for the clamped s
  t = Math.max(0, (c.x - o.x) * d.x + (c.y + s - o.y) * d.y + (c.z - o.z) * d.z);
  const px = o.x + d.x * t - c.x, py = o.y + d.y * t - (c.y + s), pz = o.z + d.z * t - c.z;
  const dist2 = px * px + py * py + pz * pz;
  if (dist2 > radius * radius) return -1;
  return Math.max(0, t - Math.sqrt(radius * radius - dist2));
}

/** how far the capsule top (and head) of a sneaking character drops; the feet stay */
const SNEAK_DROP = 0.3;

/** Ray vs. a character as it is drawn: a sneaking one is shorter. */
export function rayCharacter(o: Vec3, d: Vec3, c: Vec3, sneak: boolean, radius = CAPSULE_RADIUS): number {
  if (!sneak) return rayCapsule(o, d, c, radius);
  return rayCapsule(o, d, { x: c.x, y: c.y - SNEAK_DROP / 2, z: c.z }, radius, CAPSULE_HALF_HEIGHT - SNEAK_DROP / 2);
}

/** height above the capsule center from which a hit counts as a head hit */
export const headLine = (headY: number, sneak: boolean) => headY - (sneak ? SNEAK_DROP : 0);

/** Random direction within a cone around `dir` (unit), half-angle up to `spread` radians. */
export function coneDir(dir: Vec3, spread: number, rnd: () => number): Vec3 {
  // orthonormal basis around dir
  const up = Math.abs(dir.y) < 0.95 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let ux = up.y * dir.z - up.z * dir.y, uy = up.z * dir.x - up.x * dir.z, uz = up.x * dir.y - up.y * dir.x;
  const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
  const vx = dir.y * uz - dir.z * uy, vy = dir.z * ux - dir.x * uz, vz = dir.x * uy - dir.y * ux;
  const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * Math.tan(spread);
  const x = dir.x + (ux * Math.cos(a) + vx * Math.sin(a)) * r;
  const y = dir.y + (uy * Math.cos(a) + vy * Math.sin(a)) * r;
  const z = dir.z + (uz * Math.cos(a) + vz * Math.sin(a)) * r;
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
}
