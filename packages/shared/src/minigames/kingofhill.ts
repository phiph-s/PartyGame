import { ARENA_ORIGIN, seeded, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';

/*
 * Hügelkönig: three stepped hex hills, one of them is active at a time. Stand on its top
 * alone to score, punch the others off. Falling off the arena just respawns you.
 */

export const KOH = {
  hills: 3,
  /** distance of the hill centers from the arena center */
  hillDist: 6.6,
  /** tier radii (bottom -> top) and step height (autostep climbs 0.4) */
  tiers: [4.0, 3.2, 2.5] as readonly number[],
  step: 0.4,
  floorR: 16,
  floorY: ARENA_ORIGIN.y + 0.4,
  /** seconds per active hill */
  phase: 15,
  /** one point per this many seconds of sole possession */
  pointEvery: 0.5,
  punchRange: 1.8,
  punchCone: Math.PI / 6, // half angle -> 60° cone
  punchCooldown: 0.6,
  punchSpeed: 9,
  punchUp: 3.5,
  punchStun: 0.5,
  names: ['Blauer Hügel', 'Gelber Hügel', 'Roter Hügel'] as readonly string[],
  colors: ['#5fc4ff', '#ffd23f', '#ff6b7d'] as readonly string[],
} as const;

/** center (x, z) of hill k */
export function hillCenter(k: number): { x: number; z: number } {
  const a = Math.PI / 2 + (k * Math.PI * 2) / KOH.hills;
  return { x: ARENA_ORIGIN.x + Math.cos(a) * KOH.hillDist, z: ARENA_ORIGIN.z + Math.sin(a) * KOH.hillDist };
}
/** y of the top surface of every hill */
export const HILL_TOP = KOH.floorY + KOH.step * KOH.tiers.length;
/** arena object index of hill k's top tier */
export const hillTopIndex = (k: number) => k * KOH.tiers.length + KOH.tiers.length - 1;

export const kingofhill: MinigameDef = {
  info: {
    id: 'kingofhill',
    name: 'Hügelkönig',
    icon: '👑',
    description: 'Steh allein auf dem leuchtenden Hügel, um Punkte zu sammeln. Schubs die anderen runter! Der Hügel wechselt alle 13 Sekunden.',
    controls: 'WASD laufen · Leertaste springen · Linksklick schlagen',
    duration: 60,
  },

  buildArena(seed): ArenaDef {
    const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
    const rnd = seeded(seed ^ 0x4b0f);
    const fy = KOH.floorY;
    const objects: ArenaObject[] = [];
    const tierColors = ['#9be27a', '#b5ec98'];
    for (let k = 0; k < KOH.hills; k++) {
      const c = hillCenter(k);
      KOH.tiers.forEach((r, i) => {
        const top = fy + KOH.step * (i + 1);
        const last = i === KOH.tiers.length - 1;
        objects.push({
          kind: 'cyl', x: c.x, y: (fy - 0.2 + top) / 2, z: c.z, hx: r, hy: (top - fy + 0.2) / 2, hz: 0, tess: 6, yaw: Math.PI / 6,
          color: last ? KOH.colors[k] : tierColors[i % 2], tag: last ? `zone:${k}` : 'hill',
        });
      });
    }
    // main floor (hexagon) with a darker underside
    objects.push({ kind: 'cyl', x: ox, y: oy, z: oz, hx: KOH.floorR, hy: 0.4, hz: 0, tess: 6, color: '#e8dcc0', tag: 'floor' });
    objects.push({ kind: 'cyl', x: ox, y: oy - 1.2, z: oz, hx: KOH.floorR - 1.2, hy: 0.8, hz: 0, tess: 6, color: '#a8957a', collide: false });
    objects.push({ kind: 'cyl', x: ox, y: fy + 0.01, z: oz, hx: KOH.floorR - 0.5, hy: 0.012, hz: 0, tess: 6, color: '#f3ead6', collide: false });
    // central rock: breaks lines, something to dodge around
    objects.push({ kind: 'cyl', x: ox, y: fy + 0.5, z: oz, hx: 1.2, hy: 0.5, hz: 0, tess: 5, yaw: rnd() * 6.28, color: '#c9c2b4' });
    // a few crates scattered between the hills (seeded)
    const crateColors = ['#ff9f80', '#7fd1ff', '#ffd36e', '#c69cff'];
    let placed = 0;
    for (let tries = 0; tries < 200 && placed < 6; tries++) {
      const a = rnd() * Math.PI * 2, r = 3 + rnd() * 9;
      const x = ox + Math.cos(a) * r, z = oz + Math.sin(a) * r;
      let ok = r < 12.5;
      for (let k = 0; k < KOH.hills && ok; k++) {
        const c = hillCenter(k);
        if (Math.hypot(x - c.x, z - c.z) < KOH.tiers[0] + 1.6) ok = false;
      }
      for (const o of objects) if (ok && o.tag === 'crate' && Math.hypot(x - o.x, z - o.z) < 3) ok = false;
      if (!ok) continue;
      objects.push({ kind: 'box', x, y: fy + 0.45, z, hx: 0.55, hy: 0.45, hz: 0.55, yaw: rnd() * 6.28, color: crateColors[placed % 4], tag: 'crate' });
      placed++;
    }
    // spectator balcony (nobody is eliminated here, but the framework wants one)
    objects.push({ kind: 'box', x: ox, y: oy + 6, z: oz - 20, hx: 5, hy: 0.3, hz: 2, color: '#c9c2b4', tag: 'spectator' });
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 2 + Math.PI / 3 + (i / 8) * Math.PI * 2;
      spawns.push({ x: ox + Math.cos(a) * 11.6, y: fy + 1.2, z: oz + Math.sin(a) * 11.6 });
    }
    // crates must not sit on spawns
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i];
      if (o.tag === 'crate' && spawns.some((s) => Math.hypot(s.x - o.x, s.z - o.z) < 2.2)) objects.splice(i, 1);
    }
    return { objects, spawns, spectator: { x: ox, y: oy + 7.5, z: oz - 20 }, killY: oy - 9, spawnYaw: undefined };
  },
};
