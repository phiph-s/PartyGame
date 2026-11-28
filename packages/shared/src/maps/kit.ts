import { stallPose, type BoardDef } from '../board.ts';
import type { BoxKind, BoxProp, CylProp } from '../level.ts';

/* Small deterministic helpers shared by the map builders. */

/** true if (x, z) is within r of a tile, a stall or the middle of a board edge */
export function nearBoard(board: BoardDef, x: number, z: number, r: number): boolean {
  for (const n of board.nodes) {
    if (Math.hypot(n.x - x, n.z - z) < r) return true;
    if (n.type === 'shop') { const st = stallPose(n); if (Math.hypot(st.x - x, st.z - z) < r * 0.8 + 0.6) return true; }
    for (const m of n.next) {
      const o = board.nodes[m];
      // distance to the segment
      const dx = o.x - n.x, dz = o.z - n.z, l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - n.x) * dx + (z - n.z) * dz) / l2));
      if (Math.hypot(n.x + dx * t - x, n.z + dz * t - z) < r * 0.8) return true;
    }
  }
  return false;
}

/**
 * Wooden walkway ("Steg") from (x1,z1) at deck height y1 to (x2,z2) at y2: short planks that
 * step evenly (each step far below the autostep height), optional rails as solid walls.
 */
export function walkway(boxes: BoxProp[], a: { x: number; z: number; y: number }, b: { x: number; z: number; y: number }, opts: {
  width?: number; kind?: BoxKind; color?: string; rails?: boolean; gate?: string; tag?: string; plank?: number; railColor?: string;
} = {}) {
  const w = opts.width ?? 3.2;
  const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
  const n = Math.max(1, Math.ceil(len / (opts.plank ?? 1.05)));
  const yaw = Math.atan2(dx, dz);
  const ux = dx / len, uz = dz / len; // along
  const px = uz, pz = -ux; // across (right)
  const seg = len / n;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const cx = a.x + dx * t, cz = a.z + dz * t;
    const top = a.y + (b.y - a.y) * t;
    const tag = opts.tag ? `${opts.tag}:${i}` : undefined;
    boxes.push({
      x: cx, y: top - 0.11, z: cz, hx: w / 2 * (i % 2 ? 0.97 : 1), hy: 0.11, hz: seg / 2 * 1.04, yaw: yaw + ((i * 7919) % 13 - 6) * 0.004,
      kind: opts.kind ?? 'plank', color: i % 3 === 1 ? undefined : opts.color, gate: opts.gate, tag,
    });
    if (opts.rails !== false) {
      for (const side of [-1, 1]) {
        const rx = cx + px * side * (w / 2 - 0.07), rz = cz + pz * side * (w / 2 - 0.07);
        // solid (invisible) wall for collision + a visible rail and posts
        boxes.push({ x: rx, y: top + 0.55, z: rz, hx: 0.07, hy: 0.55, hz: seg / 2 * 1.02, yaw, kind: 'wood', visible: false, gate: opts.gate, tag });
        boxes.push({ x: rx, y: top + 0.95, z: rz, hx: 0.06, hy: 0.05, hz: seg / 2 * 1.02, yaw, kind: 'wood', color: opts.railColor, collide: false, tag });
        if (i % 2 === 0) boxes.push({ x: rx, y: top + 0.48, z: rz, hx: 0.07, hy: 0.5, hz: 0.07, yaw, kind: 'wood', color: '#7a4d27', collide: false, tag });
      }
    }
  }
}

/** Small cottage: walls + pyramid roof. */
export function cottage(boxes: BoxProp[], cyls: CylProp[], x: number, y: number, z: number, yaw: number, s = 1, wall = '#f1e3c6', roof = '#c8553d') {
  boxes.push({ x, y: y + 1.3 * s, z, hx: 1.7 * s, hy: 1.3 * s + 0.4, hz: 1.4 * s, yaw, kind: 'stone', color: wall });
  boxes.push({ x, y: y + 2.65 * s, z, hx: 1.8 * s, hy: 0.08, hz: 1.5 * s, yaw, kind: 'wood', collide: false });
  cyls.push({ x, y: y + 3.6 * s, z, r: 2.55 * s, rTop: 0, hh: 0.95 * s, tess: 4, yaw: yaw + Math.PI / 4, kind: 'roof', color: roof, collide: false });
  // door
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  boxes.push({ x: x + fx * 1.42 * s, y: y + 0.75 * s, z: z + fz * 1.42 * s, hx: 0.38 * s, hy: 0.75 * s, hz: 0.04, yaw, kind: 'wood', color: '#7a4d27', collide: false });
}

/** Highest collidable top at (x, z) among boxes / cylinders (or `none`). */
export function surfaceOf(boxes: BoxProp[], cyls: CylProp[], x: number, z: number, none = -50): number {
  let best = none;
  for (const b of boxes) {
    if (b.collide === false || b.visible === false) continue;
    const top = b.y + b.hy;
    if (top <= best) continue;
    const dx = x - b.x, dz = z - b.z, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    if (Math.abs(lx) <= b.hx && Math.abs(lz) <= b.hz) best = top;
  }
  for (const cy of cyls) {
    if (cy.collide === false) continue;
    const top = cy.y + cy.hh;
    if (top > best && Math.hypot(x - cy.x, z - cy.z) <= (cy.rTop ?? cy.r) * 0.92) best = top;
  }
  return best;
}

/** Floating island: grass slab (collides), earth band and a rocky cone underneath (visual). */
export function floatingIsland(cyls: CylProp[], x: number, z: number, top: number, r: number, tess = 9, yaw = 0, grass = '#86d65e') {
  cyls.push({ x, y: top - 0.5, z, r, hh: 0.5, tess, yaw, kind: 'grass', color: grass });
  cyls.push({ x, y: top - 1.55, z, r: r * 0.84, rTop: r * 0.98, hh: 0.56, tess, yaw, kind: 'dark', color: '#9a6a43', collide: false });
  const hh = r * 0.42;
  cyls.push({ x, y: top - 2.1 - hh, z, r: r * 0.14, rTop: r * 0.84, hh, tess, yaw: yaw + 0.3, kind: 'rock', color: '#8d8a94', collide: false });
}
