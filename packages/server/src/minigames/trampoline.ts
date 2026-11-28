import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS } from '@party/shared/movement.ts';
import {
  BUMPERS, LEVELS, PADS, STATIONS, TRAMP, bumperPos, launch, padActive, padPos, trampIndices, type Flight,
} from '@party/shared/minigames/trampoline.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

const { x: OX, y: OY, z: OZ } = ARENA_ORIGIN;
const FEET = CAPSULE_HALF_HEIGHT + CAPSULE_RADIUS; // capsule center -> feet

interface Fly extends Flight { t: number; pad: number }

/**
 * Trampolin-Turm: pads launch you level by level up the tower (guided flight onto the next
 * platform), falling puts you back on your highest level. First on the summit wins;
 * the rest are ranked by level, then by the best height they reached.
 */
export function createTrampoline(): MinigameServer {
  const level = new Map<number, number>();
  const best = new Map<number, number>();
  const finished: { id: number; t: number }[] = [];
  const flying = new Map<number, Fly>();
  const lastBump = new Map<number, number>();
  /** bumpers ignore a player until this time (spawn / respawn grace) */
  const graceUntil = new Map<number, number>();
  const GRACE = 2.5;
  let glowIdx: number[] = [];
  let dirty = true;

  const isDone = (id: number) => finished.some((f) => f.id === id);

  const publish = (ctx: MinigameContext) => {
    ctx.setState({ lv: Object.fromEntries([...level]), fin: finished.map((f) => f.id) });
    dirty = false;
  };

  const status = (ctx: MinigameContext) => {
    if (!finished.length) {
      const top = Math.max(0, ...ctx.alive().map((id) => level.get(id) ?? 0));
      ctx.setStatus(top > 0 ? `Ganz vorne: Level ${top}/${LEVELS}` : 'Ab nach oben!');
    } else ctx.setStatus(`${finished.length} oben angekommen`);
  };

  /** respawn spot on level k: the center of its platform (characters don't collide with each other) */
  const spot = (k: number) => {
    const s = STATIONS[k];
    return { x: OX + s.x, y: OY + s.top + 1.2, z: OZ + s.z };
  };

  const onStation = (k: number, px: number, py: number, pz: number) => {
    const s = STATIONS[k];
    const feet = py - FEET - OY;
    return Math.abs(feet - s.top) < 0.6 && Math.hypot(px - OX - s.x, pz - OZ - s.z) < s.r + 0.3;
  };

  /** standing on a higher level's platform = new checkpoint (summit = finish) */
  const checkLevel = (ctx: MinigameContext, id: number) => {
    const c = ctx.char(id);
    if (!c || !c.grounded || isDone(id)) return;
    const cur = level.get(id) ?? 0;
    for (let k = LEVELS; k > cur; k--) {
      if (!onStation(k, c.px, c.py, c.pz)) continue;
      level.set(id, k);
      ctx.setScore(id, k);
      dirty = true;
      if (k === LEVELS) {
        finished.push({ id, t: ctx.time });
        ctx.emit({ k: 'fin', id, place: finished.length, x: c.px, y: c.py, z: c.pz });
      } else ctx.emit({ k: 'lv', id, n: k });
      status(ctx);
      break;
    }
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      glowIdx = trampIndices(ctx.arena).glow;
      for (const id of ctx.players) { level.set(id, 0); best.set(id, 0); ctx.setScore(id, 0); graceUntil.set(id, GRACE); }
      status(ctx);
      publish(ctx);
    },

    tick(ctx) {
      const t = ctx.time;
      // timed pads: glow on/off on a fixed clock (clients predict the warning from the same clock)
      PADS.forEach((p, i) => {
        if (p.kind !== 'timed') return;
        const on = padActive(p, t);
        if (on !== ctx.isObjectOn(glowIdx[i])) ctx.setObject(glowIdx[i], on);
      });
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (!c) continue;
        const feet = c.py - FEET - OY;
        if (feet > (best.get(id) ?? 0)) best.set(id, feet);
        // --- bumpers ---
        if (t - (lastBump.get(id) ?? -9) > TRAMP.bumpCooldown && t >= (graceUntil.get(id) ?? 0)) {
          for (const b of BUMPERS) {
            if (feet > b.top + TRAMP.bumperH || feet + FEET * 2 < b.top) continue;
            const q = bumperPos(b, t);
            const dx = c.px - OX - q.x, dz = c.pz - OZ - q.z;
            const d = Math.hypot(dx, dz);
            if (d > TRAMP.bumperR + CAPSULE_RADIUS + 0.05) continue;
            const nx = d > 0.01 ? dx / d : 1, nz = d > 0.01 ? dz / d : 0;
            flying.delete(id);
            c.vx = 0; c.vz = 0;
            ctx.knockback(id, nx * TRAMP.bumpSpeed, TRAMP.bumpUp, nz * TRAMP.bumpSpeed, 0.45);
            lastBump.set(id, t);
            ctx.emit({ k: 'bump', id, b: BUMPERS.indexOf(b), x: c.px, y: c.py, z: c.pz });
            break;
          }
        }
        checkLevel(ctx, id);
        // --- fell well below the current level: back up (no long fall into the void) ---
        const lv = level.get(id) ?? 0;
        if (lv > 0 && feet < STATIONS[lv].top - TRAMP.fallBelow && !flying.has(id)) {
          ctx.teleport(id, spot(lv));
          graceUntil.set(id, t + GRACE);
          ctx.emit({ k: 'respawn', id, n: lv });
        }
      }
      if (dirty) publish(ctx);
    },

    /** after each movement step of a player: pad triggers and guided flights (same rate as the client's prediction) */
    input(ctx, id) {
      const c = ctx.char(id);
      if (!c) return;
      const dt = 1 / 60;
      const fl = flying.get(id);
      if (fl) {
        fl.t += dt;
        const expect = fl.vy - TRAMP.gUp * fl.t;
        if (fl.t < fl.t1 && c.vy > 0.3 * expect) c.vy = expect; // undo early jump-release cuts
        c.vx = fl.u * fl.dx;
        c.vz = fl.u * fl.dz;
        c.kb = Math.max(0.02, fl.T - fl.t + 0.05);
        const feet = c.py - FEET - OY;
        if ((c.grounded && fl.t > 0.1) || fl.t > fl.T + 0.6 || (fl.t > fl.t1 && feet < fl.top - 1.5)) {
          flying.delete(id);
          c.kb = 0;
          if (c.grounded) { c.vx *= 0.3; c.vz *= 0.3; }
        } else if (fl.t < fl.t1) return;
      }
      checkLevel(ctx, id);
      if (c.vy > 2) return;
      const t = ctx.time;
      const feet = c.py - FEET - OY;
      for (let i = 0; i < PADS.length; i++) {
        const p = PADS[i];
        const surf = p.top + TRAMP.padBaseH;
        if (feet < surf - TRAMP.trigBelow || feet > surf + TRAMP.trigAbove) continue;
        if (!padActive(p, t)) continue;
        const q = padPos(p, t);
        if (Math.hypot(c.px - OX - q.x, c.pz - OZ - q.z) > p.r + TRAMP.trigExtraR) continue;
        const f = launch(c.px - OX, c.pz - OZ, surf, p.to, p.lob);
        flying.set(id, { ...f, t: 0, pad: i });
        c.vy = f.vy;
        c.vx = f.u * f.dx;
        c.vz = f.u * f.dz;
        c.grounded = false; c.coyote = 0; c.jumpBuffer = 0;
        c.kb = f.T + 0.05;
        ctx.emit({ k: 'pad', i, id });
        break;
      }
    },

    fell(ctx, id) {
      flying.delete(id);
      graceUntil.set(id, ctx.time + GRACE);
      const k = isDone(id) ? LEVELS : level.get(id) ?? 0;
      ctx.emit({ k: 'respawn', id, n: k });
      if (k === 0) {
        const i = Math.max(0, ctx.players.indexOf(id));
        const s = ctx.arena.spawns[i % ctx.arena.spawns.length];
        return { x: s.x, y: s.y, z: s.z };
      }
      return spot(k);
    },

    done(ctx) {
      const alive = ctx.alive();
      return alive.length > 0 ? alive.every(isDone) : true;
    },

    ranking(ctx) {
      const res: number[][] = [];
      for (const f of finished) {
        const last = res[res.length - 1];
        if (last && finished.find((g) => g.id === last[0])!.t === f.t) last.push(f.id);
        else res.push([f.id]);
      }
      const rest = ctx.players.filter((id) => !isDone(id));
      const key = (id: number) => (ctx.isOut(id) ? -1e6 : (level.get(id) ?? 0) * 1000 + Math.round((best.get(id) ?? 0) * 10) / 10);
      rest.sort((a, b) => key(b) - key(a));
      for (const id of rest) {
        const last = res[res.length - 1];
        if (last && !isDone(last[0]) && key(last[0]) === key(id)) last.push(id);
        else res.push([id]);
      }
      return res;
    },
  };
}
