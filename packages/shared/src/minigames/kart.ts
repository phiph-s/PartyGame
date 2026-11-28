import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';
import { TrackBuilder, trackAt, trackColliders, type Track } from './timetrial-track.ts';

/*
 * Kart-Chaos: a twisty walled circuit floating in the sky, 3 laps, drift-turbo, item boxes
 * (Turbo, Ölfleck, Rakete). Track geometry comes from the shared track builder (timetrial-track.ts).
 */

const W = 7.5;
export const KART_LAPS = 3;

/** the whole lap; `a`/`b` are the lengths of two straights that are solved so the loop closes */
function layout(a: number, b: number) {
  const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
  const t = new TrackBuilder(ox - 30, oy, oz + 40, Math.PI / 2, W);
  t.walls(true)
    .straight(10).boost(6, 0, 3).straight(a)   // start/finish straight (east)
    .arc(100, 20)                              // hairpin-ish right
    .straight(18).itemRow([-4.5, -1.5, 1.5, 4.5]).straight(12)
    .arc(-70, 24)                              // left
    .straight(16, 4)                           // up the hill
    .cp()
    .arc(150, 22)                              // long right on top
    .straight(14).straight(10, 1.6, true).jump(7) // kicker...
    .gap(1, -1.6)                              // ...drop
    .straight(b, -4)                           // down the hill (west)
    .itemRow([-4.5, -1.5, 1.5, 4.5]).straight(10)
    .arc(80, 22)
    .cp()
    .arc(-50, 20).arc(50, 20)                  // chicane
    .straight(12).boost(6, 0, 3).straight(14)
    .arc(100, 26)
    .straight(28);
  return t;
}

function buildTrack(): Track {
  // close the loop: solve the two straights so the end meets the start
  const end = (a: number, b: number) => { const t = layout(a, b); return { x: t.x - t.pts[0].x, z: t.z - t.pts[0].z }; };
  let a = 40, b = 30;
  for (let it = 0; it < 4; it++) {
    const e = end(a, b), ea = end(a + 1, b), eb = end(a, b + 1);
    const m11 = ea.x - e.x, m21 = ea.z - e.z, m12 = eb.x - e.x, m22 = eb.z - e.z;
    const det = m11 * m22 - m12 * m21;
    if (Math.abs(det) < 1e-9) break;
    a -= (m22 * e.x - m12 * e.z) / det;
    b -= (-m21 * e.x + m11 * e.z) / det;
  }
  return layout(a, b).build(true);
}

export const KART_TRACK = buildTrack();

export const ITEM_NAMES = ['', 'Turbo', 'Ölfleck', 'Rakete'] as const;
export const IT_TURBO = 1, IT_OIL = 2, IT_ROCKET = 3;

export const kart: MinigameDef = {
  info: {
    id: 'kart',
    name: 'Kart-Chaos',
    icon: '🏎️',
    description: `${KART_LAPS} Runden Kart-Rennen! Driften gibt Turbo, Item-Boxen geben Turbo, Ölfleck oder Rakete.`,
    controls: 'W/S Gas/Bremse · A/D lenken · Leertaste halten = Driften · Klick = Item · Rechtsklick = zurücksetzen',
    duration: 95,
  },

  buildArena(): ArenaDef {
    const t = KART_TRACK;
    const objects: ArenaObject[] = trackColliders(t);
    const st = trackAt(t, 0);
    // spectator balcony beside the start line
    const spec = { x: st.x - Math.cos(st.h) * (W + 12), y: st.y + 10, z: st.z + Math.sin(st.h) * (W + 12) };
    objects.push({ kind: 'cyl', x: spec.x, y: spec.y - 0.3, z: spec.z, hx: 4, hy: 0.3, hz: 4, tess: 6, color: '#c9c2b4', tag: 'spectator' });
    // starting grid behind the line: 2 columns, staggered
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const p = trackAt(t, -4 - i * 3.2, i % 2 ? 2.6 : -2.6);
      spawns.push({ x: p.x, y: p.y + 1.1, z: p.z });
    }
    return { objects, spawns, spectator: { x: spec.x, y: spec.y + 1.2, z: spec.z }, killY: Math.min(...t.pts.map((p) => p.y)) - 9, spawnYaw: st.h };
  },
};
