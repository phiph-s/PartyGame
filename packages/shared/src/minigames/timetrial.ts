import { ARENA_ORIGIN, type ArenaDef, type ArenaObject, type MinigameDef } from './types.ts';
import { TrackBuilder, trackAt, trackColliders, type Track } from './timetrial-track.ts';

/*
 * Turbo-Zeitfahren: everyone races the same floating stunt track at once (karts don't collide),
 * boost pads, two big jumps, a helix climb over a bridge, checkpoints. Falling off -> back to the
 * last checkpoint. One run from start to finish; fastest wins.
 */

const W = 6.5;

function buildTrack(): Track {
  const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
  const b = new TrackBuilder(ox - 165, oy, oz - 175, 0, W);
  b.walls(true).straight(22)              // start box (grid at d = 14)
    .walls(false).straight(18).boost(7).straight(40)
    .walls(true, false).arc(90, 40)        // sweeping right, wall outside
    .walls(false).straight(25, 8)          // climb
    .cp()
    .straight(12).boost(6, 0, 3).straight(10)
    .straight(16, 3, true).jump(10)        // ramp
    .gap(16, -5)                           // JUMP 1
    .straight(28, -2)
    .straight(20).boost(6).straight(20)
    .walls(false, true).arc(-90, 35, -4)   // left, wall outside
    .walls(false).straight(25)
    .walls(true, false).arc(50, 30)        // S-curve
    .walls(false, true).arc(-50, 30)
    .walls(false).straight(20)
    .cp()
    .walls(false, true).arc(-180, 40, 16)  // helix climb (left), wall outside
    .walls(false).straight(20)
    .boost(6, 0, 5.2).straight(18)
    .straight(14, 3, true).jump(11)        // ramp 2
    .gap(18, -6)                           // JUMP 2
    .straight(22)
    .straight(50, -4)                      // bridge over the first straight
    .cp()
    .walls(true, false).arc(90, 38, -6)
    .walls(false).straight(18).boost(6).straight(16).boost(6).straight(26)
    .walls(false, true).arc(-180, 25)      // final hairpin
    .walls(false).straight(40, -2)
    .boost(6).straight(22)
    .straight(14, 2.5, true).jump(10)      // ramp 3
    .gap(15, -4)                           // JUMP 3
    .straight(30, -1)
    .cp()
    .straight(25).boost(6).straight(30)
    .walls(false, true).arc(-90, 30)       // left, north
    .walls(false).straight(30, 6)          // last climb
    .walls(true, false).arc(40, 35)
    .walls(false, true).arc(-40, 35)
    .walls(false).boost(6).straight(36).finish()
    .walls(true).straight(40);            // run-off, closed at the end
  return b.build(false);
}

export const TT_TRACK = buildTrack();
/** grid position along the track */
export const TT_GRID_D = 14;

export const timetrial: MinigameDef = {
  info: {
    id: 'timetrial',
    name: 'Turbo-Zeitfahren',
    icon: '🏁',
    description: 'Rase über die Stunt-Strecke ins Ziel! Boost-Pads, Sprünge, Checkpoints – schnellste Zeit gewinnt.',
    controls: 'W/S Gas/Bremse · A/D lenken · Leertaste halten = Driften · Klick = zum Checkpoint',
    duration: 80,
  },

  buildArena(): ArenaDef {
    const t = TT_TRACK;
    const objects: ArenaObject[] = trackColliders(t);
    // end wall of the run-off
    const end = t.pts[t.pts.length - 1];
    objects.push({ kind: 'box', x: end.x, y: end.y + 0.5, z: end.z, hx: W + 0.5, hy: 1, hz: 0.4, yaw: end.h, color: '#ffffff', visible: false });
    // spectator balcony above the start
    const st = trackAt(t, 0);
    const spec = { x: st.x - Math.cos(st.h) * (W + 14), y: st.y + 12, z: st.z + Math.sin(st.h) * (W + 14) };
    objects.push({ kind: 'cyl', x: spec.x, y: spec.y - 0.3, z: spec.z, hx: 4, hy: 0.3, hz: 4, tess: 6, color: '#c9c2b4', tag: 'spectator' });
    // one row across the road, all equal distance to the line
    const spawns = [];
    for (let i = 0; i < 8; i++) {
      const lat = ((i % 2 ? 1 : -1) * (Math.floor(i / 2) * 2 + 1) * 0.8);
      const p = trackAt(t, TT_GRID_D, lat);
      spawns.push({ x: p.x, y: p.y + 1.1, z: p.z });
    }
    return { objects, spawns, spectator: { x: spec.x, y: spec.y + 1.2, z: spec.z }, killY: Math.min(...t.pts.map((p) => p.y)) - 9, spawnYaw: t.pts[0].h };
  },
};
