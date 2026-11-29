import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, Vector3, type Scene } from '@babylonjs/core';
import { Spring } from '@party/shared/spring.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { SIMON, simonText, ZONES, zoneCenter, type SimonState } from '@party/shared/minigames/simon.ts';
import type { MinigameView, SeatView } from './types.ts';

/*
 * Simon sagt view: the big command board (DynamicTexture) with a 3D countdown bar,
 * glowing target zones, trapdoors under players who failed, sounds and the HUD line.
 * Split-screen: the screen-edge flash, own fail sound and the HUD line are per seat.
 */

interface Trap { hole: Mesh; flapA: Mesh; flapB: Mesh; t: number; on: boolean }

export function createSimonView(): MinigameView {
  const M = SIMON;
  const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
  let st: SimonState = { ph: 'wait', i: 0, c: 'jump', a: 0, p: '', s: true, t0: 0, t1: 0, f: [], m: false };
  let board: Mesh | null = null;
  let tex: DynamicTexture | null = null;
  let texKey = '';
  let bar: Mesh | null = null;
  let barBack: Mesh | null = null;
  let barMat: StandardMaterial | null = null;
  const mats: StandardMaterial[] = [];
  const meshes: Mesh[] = [];
  const zoneGlow: { mesh: Mesh; mat: StandardMaterial }[] = [];
  const traps: Trap[] = [];
  const punch = new Spring(4, 0.3, 1);
  let clock = 0;
  let lastBeep = -1;
  /** names of the last failers (for the board) */
  let failNames: string[] = [];

  const panel = (g: CanvasRenderingContext2D, bg: string, border: string) => {
    g.clearRect(0, 0, 1024, 460);
    g.fillStyle = bg;
    g.beginPath();
    g.roundRect(6, 6, 1012, 448, 40);
    g.fill();
    g.lineWidth = 12;
    g.strokeStyle = border;
    g.stroke();
  };
  const text = (g: CanvasRenderingContext2D, s: string, y: number, size: number, color: string, maxW = 960) => {
    g.font = `900 ${size}px system-ui, sans-serif`;
    const w = g.measureText(s).width;
    if (w > maxW) { size = Math.floor(size * maxW / w); g.font = `900 ${size}px system-ui, sans-serif`; }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = Math.max(6, size * 0.1);
    g.strokeStyle = 'rgba(10,14,30,0.85)';
    g.strokeText(s, 512, y);
    g.fillStyle = color;
    g.fillText(s, 512, y);
  };

  const drawBoard = () => {
    if (!tex) return;
    const key = `${st.ph}|${st.i}|${st.p}|${st.c}|${st.a}|${st.f.join(',')}|${st.m}|${failNames.join(',')}`;
    if (key === texKey) return;
    texKey = key;
    const g = tex.getContext() as unknown as CanvasRenderingContext2D;
    if (st.ph === 'wait') {
      panel(g, 'rgba(34,42,80,0.96)', '#ffd36e');
      text(g, 'Simon sagt …', 150, 120, '#ffd36e');
      text(g, 'Nur gehorchen, wenn', 280, 62, '#ffffff');
      text(g, '„Simon sagt:“ davorsteht!', 360, 62, '#ffffff');
    } else if (st.ph === 'cmd') {
      const zone = st.c === 'zone' ? ZONES[st.a] : null;
      panel(g, 'rgba(34,42,80,0.96)', zone ? zone.css : '#ffffff');
      text(g, `#${st.i}`, 52, 40, 'rgba(255,255,255,0.55)');
      if (st.p) text(g, st.p, 130, 96, '#ffd36e');
      text(g, simonText(st.c, st.a), st.p ? 290 : 230, 150, zone ? zone.css : '#ffffff');
    } else {
      if (st.m) {
        panel(g, 'rgba(70,52,20,0.96)', '#ffd36e');
        text(g, 'Alle falsch!', 150, 130, '#ffd36e');
        text(g, 'Gnade – niemand fliegt raus.', 300, 66, '#ffffff');
      } else if (st.f.length) {
        panel(g, 'rgba(80,26,30,0.96)', '#ff6b70');
        text(g, st.f.length === 1 ? 'Raus!' : `${st.f.length} raus!`, 130, 130, '#ff8a8a');
        text(g, failNames.join(', '), 280, 62, '#ffffff');
        text(g, st.s ? 'Simon hat es gesagt!' : 'Simon hat das nicht gesagt!', 380, 52, '#ffd36e');
      } else {
        panel(g, 'rgba(20,70,40,0.96)', '#6fe07f');
        text(g, 'Alle richtig!', 170, 130, '#9bffad');
        text(g, st.s ? 'Simon hat es gesagt.' : 'Simon hat das nicht gesagt!', 320, 60, '#ffffff');
      }
    }
    tex.update();
  };

  const trapFor = () => traps.find((t) => !t.on) ?? traps[0];

  return {
    mount(ctx) {
      const s: Scene = ctx.scene;
      const bz = oz + M.boardZ, by = oy + M.boardY;
      tex = new DynamicTexture('simonBoard', { width: 1024, height: 460 }, s, true);
      tex.hasAlpha = true;
      const bm = new StandardMaterial('simonBoardMat', s);
      bm.diffuseTexture = tex;
      bm.emissiveColor = Color3.White();
      bm.disableLighting = true;
      bm.useAlphaFromDiffuseTexture = true;
      bm.fogEnabled = false;
      mats.push(bm);
      board = MeshBuilder.CreatePlane('simonBoardPlane', { width: M.boardW, height: M.boardW * 460 / 1024 }, s);
      board.position.set(ox, by + 0.35, bz + 0.03);
      board.rotation.y = Math.PI;
      board.material = bm;
      board.isPickable = false;
      meshes.push(board);

      // countdown bar under the text
      const backMat = new StandardMaterial('simonBarBack', s);
      backMat.disableLighting = true;
      backMat.emissiveColor = Color3.FromHexString('#1b2140');
      mats.push(backMat);
      barBack = MeshBuilder.CreateBox('simonBarBack', { width: M.boardW - 1, height: 0.5, depth: 0.05 }, s);
      barBack.position.set(ox, by - M.boardH / 2 + 0.05, bz + 0.05);
      barBack.material = backMat;
      barBack.isPickable = false;
      meshes.push(barBack);
      barMat = new StandardMaterial('simonBar', s);
      barMat.disableLighting = true;
      barMat.emissiveColor = Color3.FromHexString('#ffd36e');
      mats.push(barMat);
      bar = MeshBuilder.CreateBox('simonBarMesh', { width: 1, height: 0.38, depth: 0.08 }, s);
      bar.position.set(ox, by - M.boardH / 2 + 0.05, bz + 0.08);
      bar.material = barMat;
      bar.isPickable = false;
      meshes.push(bar);

      // glow plates on the zones (pulse when a zone is called)
      ZONES.forEach((zn, k) => {
        const c = zoneCenter(k);
        const m = new StandardMaterial('simonZone' + k, s);
        m.disableLighting = true;
        m.emissiveColor = Color3.FromHexString(zn.color);
        m.alpha = 0;
        mats.push(m);
        const mesh = MeshBuilder.CreateCylinder('simonZoneGlow', { diameter: (M.zoneR + 0.2) * 2, height: 0.06, tessellation: 6 }, s);
        mesh.position.set(c.x, oy + 0.1, c.z);
        mesh.material = m;
        mesh.isPickable = false;
        meshes.push(mesh);
        zoneGlow.push({ mesh, mat: m });
      });

      // trapdoors (pooled)
      const holeMat = new StandardMaterial('simonHole', s);
      holeMat.disableLighting = true;
      holeMat.emissiveColor = Color3.FromHexString('#120f1c');
      mats.push(holeMat);
      const flapMat = new StandardMaterial('simonFlap', s);
      flapMat.diffuseColor = Color3.FromHexString('#8a6a4a');
      mats.push(flapMat);
      for (let k = 0; k < 8; k++) {
        const hole = MeshBuilder.CreateCylinder('simonHoleMesh', { diameter: 1.7, height: 0.04, tessellation: 6 }, s);
        hole.material = holeMat;
        const flapA = MeshBuilder.CreateBox('simonFlapA', { width: 0.75, height: 0.08, depth: 1.45 }, s);
        flapA.setPivotPoint(new Vector3(-0.375, 0, 0));
        flapA.material = flapMat;
        const flapB = MeshBuilder.CreateBox('simonFlapB', { width: 0.75, height: 0.08, depth: 1.45 }, s);
        flapB.setPivotPoint(new Vector3(0.375, 0, 0));
        flapB.material = flapMat;
        for (const m of [hole, flapA, flapB]) { m.isPickable = false; m.setEnabled(false); meshes.push(m); }
        traps.push({ hole, flapA, flapB, t: 0, on: false });
      }

      drawBoard();
    },

    state(ctx, s) {
      const n = s as SimonState;
      // events may already be ahead of the throttled state
      if (n.i < st.i || (n.i === st.i && st.ph === 'res' && n.ph === 'cmd')) return;
      st = n;
      failNames = st.f.map((id) => ctx.name(id));
    },

    event(ctx, e) {
      const ev = e as { k: string; id?: number; x?: number; y?: number; z?: number; f?: number[]; m?: boolean; s?: boolean };
      if (ev.k === 'cmd') {
        const c = e as { i: number; c: SimonState['c']; a: number; p: string; s: boolean; t0: number; t1: number };
        st = { ...st, ph: 'cmd', i: c.i, c: c.c, a: c.a, p: c.p, s: c.s, f: [], m: false, t0: c.t0, t1: c.t1 };
        punch.impulse(4);
        // same sound for real and trick commands – listen to the words!
        ctx.audio.play('reveal', { gain: 0.9, pitch: 1.0 + (c.i % 3) * 0.06 });
        ctx.audio.play('select', { gain: 0.6 });
        lastBeep = -1;
      } else if (ev.k === 'fail' && ev.id !== undefined) {
        const tr = trapFor();
        tr.on = true; tr.t = 0;
        const x = ev.x ?? ox, z = ev.z ?? oz;
        tr.hole.position.set(x, oy + 0.08, z);
        tr.flapA.position.set(x - 0.375, oy + 0.1, z);
        tr.flapB.position.set(x + 0.375, oy + 0.1, z);
        tr.flapA.rotation.z = 0; tr.flapB.rotation.z = 0;
        for (const m of [tr.hole, tr.flapA, tr.flapB]) m.setEnabled(true);
        ctx.audio.play('trapHit', { at: { x, y: oy, z }, gain: 0.9, pitch: 0.75 });
      } else if (ev.k === 'res') {
        const f = ev.f ?? [];
        st = { ...st, ph: 'res', f, m: !!ev.m };
        failNames = f.map((id) => ctx.name(id));
        punch.impulse(-2);
        // one sound for the screen: some local player is still in
        const anyIn = ctx.locals().some((id) => !ctx.meta().out.includes(id) && !f.includes(id));
        if (ev.m) ctx.audio.play('heal', { gain: 0.7 });
        else if (anyIn) ctx.audio.play(f.length ? 'coin' : 'click', { gain: 0.6, pitch: f.length ? 1.1 : 1.3 });
      }
    },

    update(ctx, dt) {
      clock += dt;
      const t = ctx.playTime();
      drawBoard();
      const k = punch.update(dt);
      board?.scaling.set(1 + (k - 1) * 0.06, 1 + (k - 1) * 0.06, 1);

      // countdown bar
      if (bar && barMat) {
        let f = 0;
        if (st.ph === 'cmd' && st.t1 > st.t0) f = Math.max(0, Math.min(1, (st.t1 - t) / (st.t1 - st.t0)));
        const w = (M.boardW - 1.2) * f;
        bar.setEnabled(f > 0.001);
        bar.scaling.x = Math.max(0.001, w);
        bar.position.x = ox - (M.boardW - 1.2) / 2 + w / 2;
        const urgent = f < 0.35;
        barMat.emissiveColor.set(urgent ? 1 : 1, urgent ? 0.35 + Math.sin(clock * 20) * 0.1 : 0.83, urgent ? 0.35 : 0.43);
        // ticking in the last second
        if (st.ph === 'cmd') {
          const left = st.t1 - t;
          const beep = Math.floor(left / 0.33);
          if (left < 1 && left > 0 && beep !== lastBeep) { lastBeep = beep; ctx.audio.play('click', { gain: 0.3, pitch: 1.6 }); }
        }
      }
      // zone glow
      for (let i = 0; i < zoneGlow.length; i++) {
        const z = zoneGlow[i];
        const on = st.ph === 'cmd' && st.c === 'zone' && st.a === i;
        const target = on ? 0.45 + Math.sin(clock * 9) * 0.25 : 0;
        z.mat.alpha += (target - z.mat.alpha) * Math.min(1, dt * 10);
        z.mesh.position.y = oy + 0.1 + (on ? 0.05 + Math.sin(clock * 9) * 0.03 : 0);
        z.mesh.isVisible = z.mat.alpha > 0.01;
      }
      // trapdoors swing open, then close
      for (const tr of traps) {
        if (!tr.on) continue;
        tr.t += dt;
        const open = tr.t < 1.6 ? Math.min(1, tr.t * 6) : Math.max(0, 1 - (tr.t - 1.6) * 3);
        tr.flapA.rotation.z = open * 1.5;
        tr.flapB.rotation.z = -open * 1.5;
        if (tr.t > 2.0) { tr.on = false; for (const m of [tr.hole, tr.flapA, tr.flapB]) m.setEnabled(false); }
      }
    },

    seat(): SeatView {
      let flashEl: HTMLDivElement | null = null;
      let flash = 0;
      let flashColor = '255,60,60';
      return {
        mount(sc) {
          flashEl = document.createElement('div');
          flashEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;z-index:5;';
          sc.hudRoot.appendChild(flashEl);
        },

        event(sc, e) {
          const ev = e as { k: string; id?: number; f?: number[]; m?: boolean };
          if (ev.k === 'fail' && ev.id === sc.myId) {
            sc.audio.play('damage', { gain: 0.6 });
            flashColor = '255,50,50'; flash = 0.7;
          } else if (ev.k === 'res' && !ev.m && ev.f?.length) {
            const meOut = sc.meta().out.includes(sc.myId) || ev.f.includes(sc.myId);
            if (!meOut) { flashColor = '90,255,130'; flash = Math.max(flash, 0.25); }
          }
        },

        update(_sc, dt) {
          if (!flashEl) return;
          flash = Math.max(0, flash - dt * 1.5);
          flashEl.style.opacity = flash.toFixed(3);
          if (flash > 0) flashEl.style.background = `radial-gradient(ellipse at center, rgba(${flashColor},0) 35%, rgba(${flashColor},0.85) 100%)`;
        },

        hud(ctx) {
          const meta = ctx.meta();
          const alive = meta.participants.length - meta.out.length;
          if (meta.out.includes(ctx.myId)) return `Du bist raus · noch ${alive} im Spiel`;
          if (st.ph === 'wait') return 'Gleich geht es los – nur bei „Simon sagt:“ gehorchen!';
          if (st.ph === 'res') {
            if (st.f.includes(ctx.myId) && !st.m) return 'Falsch! Ab durch die Falltür …';
            return st.m ? 'Alle falsch – Gnade!' : `Richtig! · noch ${alive - (st.m ? 0 : st.f.length)} im Spiel`;
          }
          const left = Math.max(0, st.t1 - ctx.playTime());
          const f = st.t1 > st.t0 ? left / (st.t1 - st.t0) : 0;
          const n = Math.round(f * 10);
          return `${st.p ? st.p + ' ' : ''}${simonText(st.c, st.a)}  ${'▰'.repeat(n)}${'▱'.repeat(10 - n)} ${left.toFixed(1)} s`;
        },

        dispose() { flashEl?.remove(); flashEl = null; },
      };
    },

    dispose() {
      for (const m of meshes) m.dispose();
      meshes.length = 0;
      tex?.dispose();
      tex = null;
      for (const m of mats) m.dispose();
      mats.length = 0;
      zoneGlow.length = 0;
      traps.length = 0;
      board = null; bar = null; barBack = null; barMat = null;
    },
  };
}
