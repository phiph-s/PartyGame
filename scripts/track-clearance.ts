/* Reports decoration clearance on the race tracks: rocks under the road vs. road passing below,
   gates vs. road crossing above. Run: node scripts/track-clearance.ts */
import { KART_TRACK } from '../packages/shared/src/minigames/kart.ts';
import { TT_TRACK } from '../packages/shared/src/minigames/timetrial.ts';
import { ROAD_HY, roadsAround, trackAt, type Track } from '../packages/shared/src/minigames/timetrial-track.ts';

for (const [name, t] of [['kart', KART_TRACK], ['timetrial', TT_TRACK]] as [string, Track][]) {
  let rocksHit = 0, rocks = 0;
  for (let i = 0; i < t.pts.length; i += 4) {
    const p = t.pts[i];
    if (!p.road) continue;
    rocks++;
    const top = p.y - ROAD_HY * 2;
    const { below } = roadsAround(t, p.x, p.z, t.w * 0.75 * 1.15 + 2.7, top, p.d, t.w + 8);
    if (top - 13 < below + 3.2) rocksHit++;
  }
  const gates = [...t.cps, t.loop ? 0 : t.finish].map((d) => {
    const g = trackAt(t, d);
    const { above } = roadsAround(t, g.x, g.z, 1.5, g.y + 0.5, d, t.w + 6);
    return `${d.toFixed(0)}:${Number.isFinite(above) ? (above - g.y).toFixed(1) + 'm' : 'frei'}`;
  });
  console.log(`${name}: ${rocksHit}/${rocks} Stellen, an denen ein tiefer Fels in Strecke darunter ragen würde; Tore (Abstand nach oben): ${gates.join(' ')}`);
}
