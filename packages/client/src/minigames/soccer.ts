import { Color3, DynamicTexture, Mesh, MeshBuilder, Quaternion, StandardMaterial, Vector3, VertexBuffer } from '@babylonjs/core';
import { EYE_OFFSET } from '@party/shared/movement.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { GOALS, GOAL_COLORS, SIDE_N, SOCCER, stepBall, type Ball } from '@party/shared/minigames/soccer.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

const { x: OX, y: OY, z: OZ } = ARENA_ORIGIN;
const STEP = 1 / 60;

interface SoccerState { b: number[]; t: number; lt: number }
interface SoccerEvent { k: string; s?: number[]; t?: number; id?: number; g?: number; n?: number; v?: number }

/** Low-poly football: icosphere with black pentagon patches around the 12 icosahedron corners. */
function makeBall(ctx: MgViewContext): Mesh {
  const m = MeshBuilder.CreateIcoSphere('scBall', { radius: SOCCER.ballR, subdivisions: 4, flat: true }, ctx.scene);
  const pos = m.getVerticesData(VertexBuffer.PositionKind)!;
  const phi = (1 + Math.sqrt(5)) / 2;
  const corners: Vector3[] = [];
  for (const a of [-1, 1]) for (const b of [-phi, phi]) {
    corners.push(new Vector3(0, a, b).normalize(), new Vector3(a, b, 0).normalize(), new Vector3(b, 0, a).normalize());
  }
  const n = pos.length / 3;
  const col = new Float32Array(n * 4);
  const c = new Vector3();
  for (let f = 0; f < n / 3; f++) {
    c.set(0, 0, 0);
    for (let v = 0; v < 3; v++) { const i = (f * 3 + v) * 3; c.x += pos[i]; c.y += pos[i + 1]; c.z += pos[i + 2]; }
    c.normalize();
    let best = -1;
    for (const k of corners) best = Math.max(best, Vector3.Dot(c, k));
    const dark = best > 0.978;
    const shade = 0.93 + ((f * 2654435761) >>> 0) / 4294967296 * 0.07;
    for (let v = 0; v < 3; v++) {
      const o = (f * 3 + v) * 4;
      if (dark) col.set([0.12, 0.13, 0.17, 1], o); else col.set([shade, shade, shade * 0.98, 1], o);
    }
  }
  m.setVerticesData(VertexBuffer.ColorKind, col);
  const mat = new StandardMaterial('scBallMat', ctx.scene);
  mat.diffuseColor = Color3.White();
  mat.specularColor = new Color3(0.25, 0.25, 0.25);
  mat.specularPower = 32;
  m.material = mat;
  m.isPickable = false;
  m.rotationQuaternion = Quaternion.Identity();
  return m;
}

/**
 * Ballkönig: ball (client-side extrapolation of the shared ball physics), nets, fans, sounds.
 * Split-screen: kick prediction + cooldown, own kick / goal sounds and the HUD line per seat.
 */
export function createSoccerView(): MinigameView {
  const sim: Ball = { x: 0, y: SOCCER.dropHeight, z: 0, vx: 0, vy: 0, vz: 0 };
  const off = new Vector3();
  /** play time the simulation has reached */
  let simT = 0;
  let lastT = -1;
  let lastTouch = -1;
  let ball: Mesh | null = null;
  let ring: Mesh | null = null;
  const own: Mesh[] = [];
  const mats: StandardMaterial[] = [];
  let netTex: DynamicTexture | null = null;
  let board: DynamicTexture | null = null;
  let boardKey = '';
  let boardCd = 0;
  let fans: { m: Mesh; y: number; ph: number }[] = [];
  let cheer = 0;
  let t = 0;
  let celebrate = 0, celebrateUntil = -1, celebrateId = -1;
  let bounceCd = 0;
  const dq = new Quaternion();
  const axis = new Vector3();

  /** jump the simulation to a server snapshot taken at server time `st`, keep the view continuous */
  const apply = (ctx: MgViewContext, s: number[], st: number, hard: boolean) => {
    if (st < lastT - 1e-6) return; // older than what we have
    lastT = st;
    const tgt: Ball = { x: s[0], y: s[1], z: s[2], vx: s[3], vy: s[4], vz: s[5] };
    let lag = Math.min(0.3, Math.max(0, ctx.playTime() - st));
    while (lag > 1e-4) { const h = Math.min(STEP, lag); stepBall(tgt, h); lag -= h; }
    const ex = tgt.x - sim.x, ey = tgt.y - sim.y, ez = tgt.z - sim.z;
    if (hard || Math.hypot(ex, ey, ez) > 2.5) off.set(0, 0, 0);
    else off.set(off.x - ex, off.y - ey, off.z - ez);
    Object.assign(sim, tgt);
    simT = Math.max(st, ctx.playTime());
  };

  return {
    mount(ctx) {
      ball = makeBall(ctx);
      mats.push(ball.material as StandardMaterial);
      ctx.shadow.addShadowCaster(ball, false);
      own.push(ball);
      // soft glowing ring under the ball: readable position on the grass
      const rm = new StandardMaterial('scRing', ctx.scene);
      rm.diffuseColor = Color3.White(); rm.emissiveColor = new Color3(1, 1, 1); rm.disableLighting = true; rm.alpha = 0.35;
      mats.push(rm);
      ring = MeshBuilder.CreateDisc('scRingDisc', { radius: SOCCER.ballR * 0.9, tessellation: 12 }, ctx.scene);
      ring.rotation.x = Math.PI / 2;
      ring.material = rm;
      ring.isPickable = false;
      own.push(ring);

      // nets
      netTex = new DynamicTexture('scNet', { width: 128, height: 128 }, ctx.scene, true);
      netTex.hasAlpha = true;
      const g = netTex.getContext() as CanvasRenderingContext2D;
      g.clearRect(0, 0, 128, 128);
      g.strokeStyle = 'rgba(255,255,255,0.95)';
      g.lineWidth = 3;
      for (let i = 0; i <= 128; i += 16) {
        g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 128); g.stroke();
        g.beginPath(); g.moveTo(0, i); g.lineTo(128, i); g.stroke();
      }
      netTex.update();
      netTex.uScale = 3; netTex.vScale = 1.6;
      const nm = new StandardMaterial('scNetMat', ctx.scene);
      nm.diffuseTexture = netTex;
      nm.useAlphaFromDiffuseTexture = true;
      nm.backFaceCulling = false;
      nm.emissiveColor = new Color3(0.55, 0.55, 0.55);
      nm.specularColor = Color3.Black();
      mats.push(nm);
      const A = SOCCER.apothem, GW = SOCCER.goalHalf, GD = SOCCER.goalDepth, GH = SOCCER.goalHeight;
      for (let k = 0; k < GOALS; k++) {
        const n = SIDE_N[k * 2];
        const tx = -n.z, tz = n.x;
        const yaw = -((k * 2 * Math.PI) / 4 + Math.PI / 2);
        const back = MeshBuilder.CreatePlane('scNetB', { width: GW * 2, height: GH }, ctx.scene);
        back.position.set(OX + n.x * (A + GD), OY + GH / 2, OZ + n.z * (A + GD));
        back.rotation.y = yaw;
        const roof = MeshBuilder.CreatePlane('scNetR', { width: GW * 2, height: GD }, ctx.scene);
        roof.position.set(OX + n.x * (A + GD / 2), OY + GH, OZ + n.z * (A + GD / 2));
        roof.rotation.set(Math.PI / 2, yaw, 0);
        own.push(back, roof);
        for (const s of [-1, 1]) {
          const side = MeshBuilder.CreatePlane('scNetS', { width: GD, height: GH }, ctx.scene);
          side.position.set(OX + n.x * (A + GD / 2) + tx * GW * s, OY + GH / 2, OZ + n.z * (A + GD / 2) + tz * GW * s);
          side.rotation.y = yaw + Math.PI / 2;
          own.push(side);
        }
        // colored side bars on the net roof
        const cm = new StandardMaterial('scGoalCol', ctx.scene);
        cm.diffuseColor = Color3.FromHexString(GOAL_COLORS[k]);
        cm.emissiveColor = Color3.FromHexString(GOAL_COLORS[k]).scale(0.3);
        mats.push(cm);
        for (const s of [-1, 1]) {
          const bar = MeshBuilder.CreateBox('scGoalBar', { width: 0.12, height: 0.12, depth: GD }, ctx.scene);
          bar.position.set(OX + n.x * (A + GD / 2) + tx * GW * s, OY + GH, OZ + n.z * (A + GD / 2) + tz * GW * s);
          bar.rotation.y = yaw + Math.PI / 2 + Math.PI / 2;
          bar.material = cm;
          ctx.shadow.addShadowCaster(bar, false);
          own.push(bar);
        }
      }
      for (const m of own) { m.isPickable = false; if (m.name.startsWith('scNet')) m.material = nm; }
      // jumbotron above the spectator box: live table
      board = new DynamicTexture('scBoard', { width: 512, height: 192 }, ctx.scene, true);
      const bm = new StandardMaterial('scBoardMat', ctx.scene);
      bm.diffuseTexture = board;
      bm.emissiveColor = new Color3(0.9, 0.9, 0.9);
      bm.specularColor = Color3.Black();
      mats.push(bm);
      const sp = ctx.arena.spectator;
      const scr = MeshBuilder.CreatePlane('scBoardPlane', { width: 8, height: 3 }, ctx.scene);
      scr.position.set(sp.x, sp.y + 2.4, sp.z - 1.6);
      scr.rotation.y = Math.PI;
      scr.material = bm;
      const frame = MeshBuilder.CreateBox('scBoardFrame', { width: 8.4, height: 3.4, depth: 0.3 }, ctx.scene);
      frame.position.set(sp.x, sp.y + 2.4, sp.z - 1.8);
      frame.material = mats.find((m) => m.name === 'scGoalCol') ?? null;
      own.push(scr, frame);
      // fans: bounce on their seats
      fans = [];
      ctx.arena.objects.forEach((o, i) => {
        if (o.tag !== 'fan') return;
        const m = ctx.meshes[i];
        if (!m) return;
        m.unfreezeWorldMatrix();
        fans.push({ m, y: o.y, ph: (i * 1.7) % 6.28 });
      });
    },

    state(ctx, s) {
      const st = s as SoccerState;
      lastTouch = st.lt;
      apply(ctx, st.b, st.t, false);
    },

    event(ctx, e) {
      const ev = e as SoccerEvent;
      if (ev.s && ev.t !== undefined) apply(ctx, ev.s, ev.t, ev.k === 'reset');
      const at = { x: OX + sim.x, y: OY + sim.y, z: OZ + sim.z };
      if (ev.k === 'kick') {
        if (ev.id !== undefined) lastTouch = ev.id;
        if (ev.id === undefined || !ctx.isLocal(ev.id)) {
          ctx.audio.play('diceHit', { at, gain: 1, pitch: 0.5 });
          ctx.audio.play('diceThrow', { at, gain: 0.6, pitch: 0.7 });
          ctx.figure(ev.id ?? -1)?.hit(0.4);
        } else if (ctx.locals().length > 1) ctx.figure(ev.id)?.hit(0.4);
      } else if (ev.k === 'touch') {
        if (ev.id !== undefined) lastTouch = ev.id;
        ctx.audio.play('land', { at, gain: 0.5, pitch: 1.5 });
      } else if (ev.k === 'bounce') {
        if (bounceCd <= 0) {
          bounceCd = 0.08;
          ctx.audio.play('diceHit', { at, gain: Math.min(1, (ev.v ?? 3) / 12), pitch: 0.42 + Math.random() * 0.06 });
        }
      } else if (ev.k === 'goal') {
        const k = ev.g ?? 0, n = SIDE_N[k * 2];
        const p = { x: OX + n.x * (SOCCER.apothem + 1), y: OY, z: OZ + n.z * (SOCCER.apothem + 1) };
        ctx.effects.confetti(p);
        ctx.effects.confetti({ x: p.x - n.z * 2, y: p.y, z: p.z + n.x * 2 });
        ctx.effects.confetti({ x: p.x + n.z * 2, y: p.y, z: p.z - n.x * 2 });
        celebrateUntil = ctx.playTime() + 2.5;
        celebrateId = ev.id ?? -1;
        cheer = 3;
        if (ev.id === undefined || !ctx.isLocal(ev.id)) ctx.audio.play('round', { gain: 0.8 });
        ctx.audio.play('coin', { at: p, gain: 0.6, pitch: 0.8 });
        if (ev.id !== undefined && ev.id >= 0 && (!ctx.isLocal(ev.id) || ctx.locals().length > 1)) ctx.effects.trophyOver(() => ctx.posOf(ev.id!), 2.5);
      } else if (ev.k === 'reset') {
        lastTouch = -1;
        ctx.audio.play('reveal', { gain: 0.5 });
      }
    },

    update(ctx, dt) {
      t += dt;
      bounceCd = Math.max(0, bounceCd - dt);
      celebrate = Math.max(0, celebrateUntil - ctx.playTime());
      cheer = Math.max(0, cheer - dt);
      if (!ball || !ring) return;
      if (ctx.playTime() >= 0) {
        const now = ctx.playTime();
        if (now - simT > 0.5) simT = now - 0.5; // long stall: don't spin forever
        while (simT + STEP <= now) { stepBall(sim, STEP); simT += STEP; }
      }
      const k = Math.exp(-dt / 0.12);
      off.scaleInPlace(k);
      const x = OX + sim.x + off.x, y = OY + Math.max(SOCCER.ballR, sim.y + off.y), z = OZ + sim.z + off.z;
      // roll: rotate around (v x up) by |v| / r
      const sp = Math.hypot(sim.vx, sim.vz);
      if (sp > 0.01) {
        axis.set(-sim.vz / sp, 0, sim.vx / sp);
        Quaternion.RotationAxisToRef(axis, (sp * dt) / SOCCER.ballR, dq);
        dq.multiplyToRef(ball.rotationQuaternion!, ball.rotationQuaternion!);
      }
      ball.position.set(x, y, z);
      ring.position.set(x, OY + 0.05, z);
      const hgt = y - OY - SOCCER.ballR;
      ring.scaling.setAll(Math.max(0.4, 1 - hgt * 0.15));
      (ring.material as StandardMaterial).alpha = Math.max(0.08, 0.35 - hgt * 0.06);
      // jumbotron: redraw when the table changes
      boardCd -= dt;
      if (board && boardCd <= 0) {
        boardCd = 0.4;
        const sc = ctx.meta().scores;
        const rows = Object.keys(sc).map(Number).sort((a, b) => (sc[b] ?? 0) - (sc[a] ?? 0)).slice(0, 4);
        const key = rows.map((id) => `${id}:${sc[id]}`).join(',') + celebrate.toFixed(0);
        if (key !== boardKey) {
          boardKey = key;
          const g = board.getContext() as CanvasRenderingContext2D;
          g.fillStyle = '#1d2433'; g.fillRect(0, 0, 512, 192);
          g.textBaseline = 'middle';
          if (celebrate > 0) {
            g.fillStyle = '#ffd23f'; g.font = 'bold 120px sans-serif'; g.textAlign = 'center';
            g.fillText('TOR!', 256, 100);
          } else {
            g.fillStyle = '#ffd23f'; g.font = 'bold 34px sans-serif'; g.textAlign = 'center';
            g.fillText('⚽ BALLKÖNIG', 256, 28);
            rows.forEach((id, i) => {
              const x = i % 2 ? 268 : 16, y = 82 + Math.floor(i / 2) * 64;
              g.fillStyle = ctx.color(id) || '#ffffff';
              g.fillRect(x, y - 22, 12, 44);
              g.fillStyle = '#ffffff'; g.font = 'bold 34px sans-serif'; g.textAlign = 'left';
              g.fillText(ctx.name(id).slice(0, 9), x + 22, y);
              g.textAlign = 'right';
              g.fillText(String(sc[id] ?? 0), x + 228, y);
            });
          }
          board.update();
        }
      }
      // fans hop, wildly after goals
      const amp = cheer > 0 ? 0.35 : 0.06;
      const sp2 = cheer > 0 ? 11 : 4;
      for (const f of fans) f.m.position.y = f.y + Math.max(0, Math.sin(t * sp2 + f.ph)) * amp;
    },

    seat(): SeatView {
      let kickCd = 0;
      return {
        event(sc, e) {
          const ev = e as SoccerEvent;
          if (ev.k === 'kick' && ev.id === sc.myId) sc.audio.play('diceHit', { gain: 1, pitch: 0.55 });
          else if (ev.k === 'goal' && ev.id === sc.myId) sc.audio.play('trophy', { gain: 1 });
        },

        update(_sc, dt) { kickCd = Math.max(0, kickCd - dt); },

        action(ctx, a) {
          if (a !== 'fire') return;
          ctx.audio.play('diceThrow', { gain: 0.7, pitch: 0.9 });
          if (kickCd > 0) return;
          kickCd = SOCCER.kickCooldown;
          // predict our own kick for instant feedback (the server's kick event confirms/corrects)
          const eye = ctx.eye();
          const px = eye.pos.x - OX, py = eye.pos.y - EYE_OFFSET - OY, pz = eye.pos.z - OZ;
          const dx = sim.x - px, dz = sim.z - pz, dy = sim.y - py;
          const dist = Math.hypot(dx, dz);
          const hl = Math.hypot(eye.dir.x, eye.dir.z) || 1;
          const fx = eye.dir.x / hl, fz = eye.dir.z / hl;
          let hit = dist <= SOCCER.kickRange + SOCCER.ballR && Math.abs(dy) < 2.2;
          if (hit && dist > SOCCER.ballR + 0.2) hit = (dx * fx + dz * fz) / dist >= Math.cos(SOCCER.kickCone);
          if (!hit) return;
          const up = Math.max(0, eye.dir.y);
          sim.vx = fx * SOCCER.kickSpeed + sim.vx * 0.15;
          sim.vz = fz * SOCCER.kickSpeed + sim.vz * 0.15;
          sim.vy = Math.max(sim.vy, 0) * 0.3 + SOCCER.kickLift + up * 9;
          lastTouch = ctx.myId;
          ctx.audio.play('diceHit', { gain: 1, pitch: 0.55 });
        },

        hud(ctx) {
          if (ctx.playTime() < 0) return '⚽ Vier Tore – jedes Tor zählt für dich!';
          const mine = ctx.meta().scores[ctx.myId] ?? 0;
          const who = lastTouch < 0 ? '–' : lastTouch === ctx.myId ? 'Du' : ctx.name(lastTouch);
          const goals = `${mine} ${mine === 1 ? 'Tor' : 'Tore'}`;
          if (celebrate > 0) return celebrateId === ctx.myId ? `⚽ TOR! Du hast getroffen! · ${goals}` : `⚽ TOR von ${celebrateId >= 0 ? ctx.name(celebrateId) : 'niemandem'}! · ${goals}`;
          return `${goals} · Letzter Kontakt: ${who}`;
        },
      };
    },

    dispose(ctx) {
      for (const m of own) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      own.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
      netTex?.dispose();
      board?.dispose();
      board = null;
      fans = [];
      ball = null; ring = null;
    },
  };
}
