import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from './movement.ts';

/*
 * Board items. Used in your own turn before rolling, one per turn, max 3 carried.
 * Obtained from item tiles (random) or bought at shop tiles.
 */

export type ItemId = 'shotgun' | 'rifle' | 'magnet' | 'doubleDice' | 'trap';
export type AimKind = 'none' | 'ray' | 'tile';

export interface ItemDef {
  id: ItemId;
  name: string;
  icon: string;
  price: number;
  aim: AimKind;
  desc: string;
}

export const ITEMS: Record<ItemId, ItemDef> = {
  shotgun: { id: 'shotgun', name: 'Schrotflinte', icon: '💥', price: 9, aim: 'ray', desc: 'Kurze Distanz. Alle Kugeln = volles Leben weg.' },
  rifle: { id: 'rifle', name: 'Gewehr', icon: '🎯', price: 7, aim: 'ray', desc: 'Trifft über die ganze Karte. 15 Schaden.' },
  magnet: { id: 'magnet', name: 'Münzmagnet', icon: '🧲', price: 6, aim: 'ray', desc: 'Klaut Münzen. Je näher, desto mehr.' },
  doubleDice: { id: 'doubleDice', name: 'Doppelwürfel', icon: '🎲', price: 5, aim: 'none', desc: 'Dieser Zug mit zwei Würfeln.' },
  trap: { id: 'trap', name: 'Falle', icon: '🪤', price: 4, aim: 'tile', desc: 'Auf ein Feld legen. Wer landet, verliert Leben.' },
};
export const ITEM_IDS = Object.keys(ITEMS) as ItemId[];

export const ITEM_RULES = {
  maxItems: 3,
  shotgun: { pellets: 6, spreadRad: 0.085, range: 22, damagePerPellet: 5 }, // 6 x 5 = 30 = full HP
  rifle: { range: 300, damage: 15 },
  magnet: { range: 200, maxSteal: 12, falloffDist: 70 }, // steal = maxSteal * (1 - d / falloffDist), at least 1
  trap: { range: 40, damage: 10, ownerReward: 4 },
  /** relative chance on item tiles */
  tileWeights: { shotgun: 2, rifle: 3, magnet: 3, doubleDice: 3, trap: 3 } as Record<ItemId, number>,
  shopOffers: 3,
} as const;

export function magnetSteal(dist: number): number {
  const m = ITEM_RULES.magnet;
  return Math.max(1, Math.round(m.maxSteal * Math.max(0, 1 - dist / m.falloffDist)));
}

export function randomItem(rnd: () => number): ItemId {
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
