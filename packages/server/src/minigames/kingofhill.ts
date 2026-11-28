import { BTN_FIRE } from '@party/shared/input.ts';
import { HILL_TOP, KOH, hillCenter, kingofhill } from '@party/shared/minigames/kingofhill.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

/**
 * Hügelkönig: one active hill at a time. Sole occupant scores 1 point per 0.5 s,
 * contested hills score nothing. Left click punches (cone in front). Falling = respawn.
 */
export function createKingofhill(): MinigameServer {
  const order: number[] = [];
  let phase = -1;
  let active = 0;
  let owner = -1;
  let contested = false;
  let holdAcc = 0;
  let lastState = '';
  const cooldown = new Map<number, number>();

  const onHill = (ctx: MinigameContext, id: number) => {
    const c = ctx.char(id);
    if (!c) return false;
    const h = hillCenter(active);
    return Math.hypot(c.px - h.x, c.pz - h.z) < KOH.tiers[KOH.tiers.length - 1] + 0.25 && c.py > HILL_TOP + 0.3 && c.py < HILL_TOP + 4;
  };

  const publish = (ctx: MinigameContext) => {
    const switchAt = (phase + 1) * KOH.phase;
    const next = order[phase + 1] ?? -1;
    const s = { h: active, n: ctx.time > switchAt - 3 ? next : -1, o: owner, c: contested ? 1 : 0, s: switchAt };
    const key = JSON.stringify(s);
    if (key !== lastState) { lastState = key; ctx.setState(s); }
  };

  const setPhase = (ctx: MinigameContext, p: number) => {
    phase = p;
    active = order[p] ?? active;
    owner = -1; contested = false; holdAcc = 0;
    ctx.setStatus(p === 0 ? `${KOH.names[active]} ist aktiv – erobere ihn!` : `Wechsel! Jetzt zählt: ${KOH.names[active]}`);
    ctx.emit({ k: 'hill', h: active, first: p === 0 });
  };

  return {
    rankingMode: 'score',

    start(ctx) {
      const phases = Math.ceil(kingofhill.info.duration / KOH.phase);
      for (let i = 0; i < phases; i++) {
        // shuffled rounds of all hills, never the same hill twice in a row
        const left = [0, 1, 2].filter((h) => h !== order[order.length - 1] && !order.slice(Math.floor(order.length / 3) * 3).includes(h));
        const pool = left.length ? left : [0, 1, 2].filter((h) => h !== order[order.length - 1]);
        order.push(pool[Math.floor(ctx.rnd() * pool.length)]);
      }
      setPhase(ctx, 0);
      publish(ctx);
    },

    tick(ctx, dt) {
      const p = Math.min(order.length - 1, Math.floor(ctx.time / KOH.phase));
      if (p !== phase) setPhase(ctx, p);
      let n = 0, who = -1;
      for (const id of ctx.alive()) if (onHill(ctx, id)) { n++; who = id; }
      const newOwner = n === 1 ? who : -1;
      if (newOwner !== owner) { holdAcc = 0; if (newOwner >= 0) ctx.emit({ k: 'take', id: newOwner }); }
      owner = newOwner;
      contested = n > 1;
      if (owner >= 0) {
        holdAcc += dt;
        while (holdAcc >= KOH.pointEvery - 1e-6) { holdAcc -= KOH.pointEvery; ctx.addScore(owner, 1); }
      }
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      if (!(f.buttons & BTN_FIRE) || (prev && prev.buttons & BTN_FIRE)) return;
      if ((cooldown.get(id) ?? -1) > ctx.time) return;
      const c = ctx.char(id);
      if (!c) return;
      cooldown.set(id, ctx.time + KOH.punchCooldown);
      const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
      const hitIds: number[] = [];
      for (const other of ctx.alive()) {
        if (other === id) continue;
        const o = ctx.char(other);
        if (!o) continue;
        const dx = o.px - c.px, dz = o.pz - c.pz, dy = o.py - c.py;
        const d = Math.hypot(dx, dz);
        if (d > KOH.punchRange + 0.4 || Math.abs(dy) > 1.6) continue;
        const nx = d > 0.01 ? dx / d : fx, nz = d > 0.01 ? dz / d : fz;
        if (d > 0.6 && nx * fx + nz * fz < Math.cos(KOH.punchCone)) continue;
        // cancel velocity towards the puncher so a punch always lands, then push
        const into = o.vx * nx + o.vz * nz;
        if (into < 0) { o.vx -= into * nx; o.vz -= into * nz; }
        ctx.knockback(other, nx * KOH.punchSpeed, KOH.punchUp, nz * KOH.punchSpeed, KOH.punchStun);
        hitIds.push(other);
      }
      ctx.emit({ k: 'punch', a: id, v: hitIds, x: c.px, y: c.py, z: c.pz });
    },

    fell(ctx) {
      // respawn on one of the spawns far from the active hill
      const h = hillCenter(active);
      const sorted = [...ctx.arena.spawns].sort((a, b) => Math.hypot(b.x - h.x, b.z - h.z) - Math.hypot(a.x - h.x, a.z - h.z));
      const s = sorted[Math.floor(ctx.rnd() * 3)];
      return { x: s.x, y: s.y, z: s.z };
    },
  };
}
