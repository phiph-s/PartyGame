// Prints the detected footstep surface at a few known spots of the test island.
import { buildLevel, terrainHeight } from '@party/shared/level.ts';
import { surfaceAt } from '../packages/client/src/footsteps.ts';
const level = buildLevel();
const t = level.board.nodes[3], pier = level.boxes.find((b) => b.kind === 'wood' && b.z < -29)!;
const crate = level.boxes.find((b) => b.kind === 'crate')!;
const spots: [string, number, number, number][] = [
  ['plaza', 2, terrainHeight(2, 2), 2],
  ['board tile', t.x, t.y, t.z],
  ['pier', pier.x, pier.y + pier.hy, pier.z],
  ['crate top', crate.x, crate.y + crate.hy, crate.z],
  ['beach', 0, terrainHeight(0, -27), -27],
  ['shallow water', 0, -0.2, -29],
];
for (const [name, x, y, z] of spots) console.log(name.padEnd(14), surfaceAt(level, x, y, z), `(y=${y.toFixed(2)}, ground=${terrainHeight(x, z).toFixed(2)})`);
for (let r = 20; r < 60; r += 0.5) {
  const h = terrainHeight(r, 0);
  if (h > 0.2 && h < 0.7) { console.log('beach (x=' + r + ')'.padEnd(6), surfaceAt(level, r, h, 0), `(ground=${h.toFixed(2)})`); break; }
}
