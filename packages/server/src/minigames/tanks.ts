import { BTN_ALT, BTN_FIRE } from '@party/shared/input.ts';
import { VEH_TANK } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { TANKS, tankSpawnHeading, tankWalls, travel, travelFrom, newTravel, type TankBullet } from '@party/shared/minigames/tanks.ts';
import type { MinigameContext, MinigameServer } from './types.ts';

interface Bullet extends TankBullet { born: number }
interface Mine { i: number; o: number; x: number; z: number; t: number }

/**
 * Panzerduell: tanks (VEH_TANK, turret = yaw), slow bullets simulated here in 2D against the
 * arena walls (shared `travel`): one bounce, the second wall hit or a cork block ends them,
 * bullets cancel each other. Mines (right click) blow up after a fuse, on contact with an enemy
 * or when shot. 3 lives with a short spawn protection; last tank driving wins.
 *
 * Public state: { b: [i,o,x,z,dx,dz,n,t][], m: [i,o,x,z,t][], l: {id: lives}, sp: {id: safeUntil} }
 *   (b = live bullets with their flight parameters at time t; clients fly them with `travel`)
 * Events: { k:'shot', o, x, z, b? } · { k:'bounce', x, z, b } · { k:'pop', i, x, z, o, why } (bullet gone)
 *   · { k:'hit', id, by, x, z, lives } · { k:'boom', x, z } · { k:'mine', o, x, z }
 */
export function createTanks(): MinigameServer {
  let walls: ReturnType<typeof tankWalls> = [];
  let corks = new Set<number>();
  let bullets: Bullet[] = [];
  let mines: Mine[] = [];
  let nextId = 1;
  const lives = new Map<number, number>();
  const safe = new Map<number, number>();
  const kills = new Map<number, number>();
  const lastShot = new Map<number, number>();
  const outOrder: number[] = [];
  const tr = newTravel();
  let isOff: (i: number) => boolean = () => false;
  const corkOf = (i: number) => corks.has(i);
  let dirty = true;

  const r2 = (v: number) => Math.round(v * 1000) / 1000;
  const wire = (b: Bullet) => [b.i, b.o, r2(b.x), r2(b.z), r2(b.dx), r2(b.dz), b.n, r2(b.t)];
  const publish = (ctx: MinigameContext) => {
    ctx.setState({
      b: bullets.map(wire),
      m: mines.map((m) => [m.i, m.o, r2(m.x), r2(m.z), r2(m.t)]),
      l: Object.fromEntries(lives),
      sp: Object.fromEntries([...safe].map(([id, t]) => [id, r2(t)])),
    });
    dirty = false;
  };

  const breakCork = (ctx: MinigameContext, i: number) => {
    if (!corks.has(i) || !ctx.isObjectOn(i)) return;
    ctx.setObject(i, false);
  };

  /** spawn point farthest from the other tanks */
  const respawnPoint = (ctx: MinigameContext, id: number) => {
    let best = ctx.arena.spawns[0], bestD = -1;
    for (const s of ctx.arena.spawns) {
      let d = Infinity;
      for (const o of ctx.alive()) {
        if (o === id) continue;
        const c = ctx.char(o);
        if (c) d = Math.min(d, Math.hypot(c.px - s.x, c.pz - s.z));
      }
      for (const b of bullets) d = Math.min(d, Math.hypot(b.x - s.x, b.z - s.z) + 2);
      if (d > bestD) { bestD = d; best = s; }
    }
    return best;
  };

  const hitTank = (ctx: MinigameContext, id: number, by: number) => {
    if (ctx.isOut(id) || (safe.get(id) ?? 0) > ctx.time) return;
    const c = ctx.char(id);
    if (!c) return;
    const l = (lives.get(id) ?? 1) - 1;
    lives.set(id, l);
    if (by !== id && by >= 0) { kills.set(by, (kills.get(by) ?? 0) + 1); ctx.addScore(by, 1); }
    ctx.emit({ k: 'hit', id, by, x: r2(c.px), z: r2(c.pz), lives: l });
    if (l <= 0) { ctx.eliminate(id); outOrder.push(id); }
    else {
      const s = respawnPoint(ctx, id);
      ctx.teleport(id, s, tankSpawnHeading(s.x, s.z));
      safe.set(id, ctx.time + TANKS.respawnSafe);
    }
    dirty = true;
  };

  const explode = (ctx: MinigameContext, m: Mine) => {
    mines = mines.filter((x) => x !== m);
    ctx.emit({ k: 'boom', x: r2(m.x), z: r2(m.z) });
    const R = TANKS.mineRadius;
    for (const id of ctx.alive()) {
      const c = ctx.char(id);
      if (c && Math.hypot(c.px - m.x, c.pz - m.z) < R + 0.3) hitTank(ctx, id, m.o);
    }
    bullets = bullets.filter((b) => {
      if (Math.hypot(b.x - m.x, b.z - m.z) > R) return true;
      ctx.emit({ k: 'pop', i: b.i, x: r2(b.x), z: r2(b.z), o: b.o, why: 'boom' });
      return false;
    });
    for (const i of corks) {
      const o = ctx.arena.objects[i];
      if (Math.hypot(o.x - m.x, o.z - m.z) < R + 0.6) breakCork(ctx, i);
    }
    // chain reaction
    for (const other of [...mines]) if (mines.includes(other) && Math.hypot(other.x - m.x, other.z - m.z) < R) explode(ctx, other);
    dirty = true;
  };

  const fire = (ctx: MinigameContext, id: number, yaw: number) => {
    const c = ctx.char(id);
    if (!c) return;
    if (ctx.time - (lastShot.get(id) ?? -9) < TANKS.fireCooldown) return;
    if (bullets.filter((b) => b.o === id).length >= TANKS.maxBullets) return;
    lastShot.set(id, ctx.time);
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    tr.x = c.px; tr.z = c.pz; tr.dx = dx; tr.dz = dz; tr.n = TANKS.bounces;
    tr.dead = false; tr.wall = -1; tr.cork = -1; tr.bounced = 0; tr.since = 0;
    travel(walls, isOff, tr, TANKS.muzzle, corkOf); // point-blank at a wall: bounces / pops right away
    const mx = r2(c.px + dx * TANKS.muzzle), mz = r2(c.pz + dz * TANKS.muzzle);
    if (tr.dead) {
      if (tr.cork >= 0) breakCork(ctx, tr.cork);
      ctx.emit({ k: 'shot', o: id, x: mx, z: mz });
      ctx.emit({ k: 'pop', i: 0, x: r2(tr.x), z: r2(tr.z), o: id, why: 'wall' });
      return;
    }
    const b: Bullet = { i: nextId++, o: id, x: tr.x, z: tr.z, dx: tr.dx, dz: tr.dz, n: tr.n, t: ctx.time, born: ctx.time };
    bullets.push(b);
    ctx.emit({ k: 'shot', o: id, x: mx, z: mz, b: wire(b) });
    dirty = true;
  };

  return {
    rankingMode: 'custom',

    start(ctx) {
      walls = tankWalls(ctx.arena);
      corks = new Set(walls.filter((w) => w.cork).map((w) => w.i));
      isOff = (i) => !ctx.isObjectOn(i);
      for (const id of ctx.players) {
        lives.set(id, TANKS.lives);
        kills.set(id, 0);
        const c = ctx.char(id);
        if (c) ctx.vehicle(id, VEH_TANK, tankSpawnHeading(c.px, c.pz));
        safe.set(id, 1);
      }
      ctx.setStatus('');
      publish(ctx);
    },

    input(ctx, id, f, prev) {
      const pb = prev?.buttons ?? 0;
      if (f.buttons & BTN_FIRE && !(pb & BTN_FIRE)) fire(ctx, id, f.yaw);
      if (f.buttons & BTN_ALT && !(pb & BTN_ALT)) {
        const c = ctx.char(id);
        if (c && mines.filter((m) => m.o === id).length < TANKS.maxMines) {
          // drop it behind the hull
          const x = c.px - Math.sin(c.hd) * 1.05, z = c.pz - Math.cos(c.hd) * 1.05;
          mines.push({ i: nextId++, o: id, x, z, t: ctx.time });
          ctx.emit({ k: 'mine', o: id, x: r2(x), z: r2(z) });
          dirty = true;
        }
      }
    },

    tick(ctx, dt) {
      const now = ctx.time;
      // --- bullets: fly, bounce, pop ---
      const step = TANKS.bulletSpeed * dt;
      for (let k = 0; k < bullets.length; k++) {
        const b = bullets[k];
        travelFrom(b, tr);
        travel(walls, isOff, tr, step, corkOf);
        if (tr.dead || now - b.born > TANKS.bulletLife) {
          if (tr.cork >= 0) breakCork(ctx, tr.cork);
          ctx.emit({ k: 'pop', i: b.i, x: r2(tr.x), z: r2(tr.z), o: b.o, why: 'wall' });
          bullets.splice(k--, 1);
          dirty = true;
          continue;
        }
        // (x,z,dx,dz,n) always describe the flight at time t: any snapshot is consistent
        b.x = tr.x; b.z = tr.z; b.dx = tr.dx; b.dz = tr.dz; b.n = tr.n; b.t = now;
        if (tr.bounced) {
          // new flight leg: tell clients right away so they re-sync exactly
          ctx.emit({ k: 'bounce', x: r2(tr.x), z: r2(tr.z), b: wire(b) });
          dirty = true;
        }
      }
      // bullets cancel each other
      const RR = TANKS.bulletR * 2.4;
      for (let a = 0; a < bullets.length; a++) {
        for (let c = a + 1; c < bullets.length; c++) {
          const A = bullets[a], B = bullets[c];
          if (Math.abs(A.x - B.x) > RR || Math.abs(A.z - B.z) > RR || Math.hypot(A.x - B.x, A.z - B.z) > RR) continue;
          ctx.emit({ k: 'pop', i: A.i, x: r2((A.x + B.x) / 2), z: r2((A.z + B.z) / 2), o: -1, why: 'clash' });
          ctx.emit({ k: 'pop', i: B.i, x: r2((A.x + B.x) / 2), z: r2((A.z + B.z) / 2), o: -2, why: 'clash' });
          bullets.splice(c, 1); bullets.splice(a, 1);
          a--; dirty = true;
          break;
        }
      }
      // bullets vs tanks and mines
      for (let k = 0; k < bullets.length; k++) {
        const b = bullets[k];
        let gone = false;
        for (const id of ctx.alive()) {
          if (id === b.o && now - b.born < TANKS.ownSafe) continue;
          const c = ctx.char(id);
          if (!c || Math.hypot(c.px - b.x, c.pz - b.z) > TANKS.hitR) continue;
          if ((safe.get(id) ?? 0) > now) continue; // protected tanks let bullets pass
          bullets.splice(k--, 1);
          ctx.emit({ k: 'pop', i: b.i, x: r2(b.x), z: r2(b.z), o: b.o, why: 'tank' });
          hitTank(ctx, id, b.o);
          gone = true; dirty = true;
          break;
        }
        if (gone) continue;
        const m = mines.find((m) => Math.hypot(m.x - b.x, m.z - b.z) < 0.45);
        if (m) {
          bullets.splice(k--, 1);
          explode(ctx, m);
          k = -1; // the explosion may have removed others
        }
      }
      // mines: fuse and contact
      for (const m of [...mines]) {
        if (!mines.includes(m)) continue;
        if (now - m.t >= TANKS.mineFuse) { explode(ctx, m); continue; }
        if (now - m.t < TANKS.mineArm) continue;
        for (const id of ctx.alive()) {
          if (id === m.o) continue;
          const c = ctx.char(id);
          if (c && Math.hypot(c.px - m.x, c.pz - m.z) < TANKS.mineTrigger) { explode(ctx, m); break; }
        }
      }
      // spawn protection runs out
      for (const [id, t] of safe) if (t <= now) { safe.delete(id); dirty = true; }
      // anyone leaving the room somehow (shouldn't happen): back in
      for (const id of ctx.alive()) {
        const c = ctx.char(id);
        if (c && (Math.abs(c.px - ARENA_ORIGIN.x) > TANKS.hx + 2 || Math.abs(c.pz - ARENA_ORIGIN.z) > TANKS.hz + 2)) {
          const s = respawnPoint(ctx, id);
          ctx.teleport(id, s, tankSpawnHeading(s.x, s.z));
        }
      }
      for (const id of ctx.players) if (ctx.isOut(id) && !outOrder.includes(id)) outOrder.push(id);
      const al = ctx.alive().length;
      ctx.setStatus(al > 1 ? `${al} Panzer im Rennen` : '');
      if (dirty) publish(ctx);
    },

    fell(ctx, id) {
      const s = respawnPoint(ctx, id);
      return s;
    },

    done(ctx) {
      return ctx.alive().length <= (ctx.players.length > 1 ? 1 : 0);
    },

    ranking(ctx) {
      // still driving first (more lives, then more hits), then in reverse order of elimination
      const alive = ctx.alive().sort((a, b) => (lives.get(b)! - lives.get(a)!) || (kills.get(b)! - kills.get(a)!));
      const res: number[][] = [];
      for (const id of alive) {
        const last = res[res.length - 1];
        if (last && lives.get(last[0]) === lives.get(id) && kills.get(last[0]) === kills.get(id)) last.push(id);
        else res.push([id]);
      }
      const out = ctx.players.filter((id) => ctx.isOut(id));
      for (const id of outOrder.filter((x) => out.includes(x)).reverse()) res.push([id]);
      for (const id of out) if (!outOrder.includes(id)) res.push([id]);
      return res;
    },
  };
}
