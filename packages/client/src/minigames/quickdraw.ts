import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, type Scene } from '@babylonjs/core';
import { Spring } from '@party/shared/spring.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { pedestalAngle, QUICKDRAW, type QdState } from '@party/shared/minigames/quickdraw.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Reaktionsduell view: the glowing signal lamp with colour states, a billboard sign,
 * a beacon on every pedestal (green = clicked, red = false start) and a screen flash.
 */

const COL = {
  idle: Color3.FromHexString('#5d6a8a'),
  wait: Color3.FromHexString('#34437a'),
  go: Color3.FromHexString('#3dff6e'),
  y: Color3.FromHexString('#ffd21f'),
  r: Color3.FromHexString('#ff3030'),
  white: Color3.FromHexString('#fff8ec'),
};

interface Beacon { mesh: Mesh; mat: StandardMaterial; pop: Spring }

export function createQuickdrawView(): MinigameView {
  let st: QdState = { r: 0, n: QUICKDRAW.rounds, ph: 'pause', fk: '', fs: [], cl: [] };
  let lamp: Mesh | null = null;
  let lampMat: StandardMaterial | null = null;
  const bulbs: Mesh[] = [];
  let bulbMat: StandardMaterial | null = null;
  let halo: Mesh | null = null;
  let haloMat: StandardMaterial | null = null;
  let sign: Mesh | null = null;
  let signTex: DynamicTexture | null = null;
  let signMat: StandardMaterial | null = null;
  const beacons: Beacon[] = [];
  const mats: StandardMaterial[] = [];
  const punch = new Spring(4, 0.3, 1);
  let clock = 0;
  let tickT = 0;
  let signKey = '';

  const drawSign = (lines: { text: string; color: string; size: number }[], bg: string) => {
    const key = lines.map((l) => l.text + l.color).join('|') + bg;
    if (!signTex || key === signKey) return;
    signKey = key;
    const g = signTex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 1024, 512);
    // rounded panel
    g.fillStyle = bg;
    const r = 60;
    g.beginPath();
    g.moveTo(r, 8); g.lineTo(1024 - r, 8); g.quadraticCurveTo(1016, 8, 1016, r);
    g.lineTo(1016, 504 - r); g.quadraticCurveTo(1016, 504, 1024 - r, 504);
    g.lineTo(r, 504); g.quadraticCurveTo(8, 504, 8, 504 - r);
    g.lineTo(8, r); g.quadraticCurveTo(8, 8, r, 8);
    g.closePath();
    g.fill();
    g.lineWidth = 14;
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const total = lines.reduce((a, l) => a + l.size * 1.15, 0);
    let y = 256 - total / 2;
    for (const l of lines) {
      y += l.size * 0.575;
      g.font = `900 ${l.size}px system-ui, sans-serif`;
      g.lineWidth = Math.max(6, l.size * 0.09);
      g.strokeStyle = 'rgba(15,20,40,0.8)';
      g.strokeText(l.text, 512, y);
      g.fillStyle = l.color;
      g.fillText(l.text, 512, y);
      y += l.size * 0.575;
    }
    signTex.update();
  };

  const colCache = new Map<number, Color3>();
  const colorOf = (ctx: MgViewContext, id: number) => {
    let c = colCache.get(id);
    if (!c) { c = Color3.FromHexString(ctx.color(id)); colCache.set(id, c); }
    return c;
  };

  const pedestalOf = (ctx: MgViewContext, id: number) => ctx.meta().participants.indexOf(id) % 8;

  const resultLines = (ctx: MgViewContext) => {
    const lines: { text: string; color: string; size: number }[] = [];
    if (!st.cl.length) {
      lines.push({ text: st.fs.length ? 'Fehlstart!' : 'Zu langsam!', color: '#ff8a7a', size: 120 });
    } else {
      for (const [id, ms, pl] of st.cl.slice(0, 3)) {
        lines.push({ text: `${pl}. ${ctx.name(id)} ${ms} ms`, color: ctx.color(id), size: st.cl.length > 2 ? 84 : 100 });
      }
    }
    return lines;
  };

  return {
    mount(ctx) {
      const s: Scene = ctx.scene;
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      const ly = oy + QUICKDRAW.lampY;
      lampMat = new StandardMaterial('qdLamp', s);
      lampMat.diffuseColor = COL.idle;
      lampMat.emissiveColor = COL.idle.scale(0.6);
      lampMat.specularColor = new Color3(0.3, 0.3, 0.3);
      mats.push(lampMat);
      lamp = MeshBuilder.CreateCylinder('qdLampMesh', { diameter: 3.6, height: 2.9, tessellation: 8 }, s);
      lamp.rotation.y = Math.PI / 8;
      lamp.position.set(ox, ly, oz);
      lamp.material = lampMat;
      lamp.isPickable = false;
      ctx.shadow.addShadowCaster(lamp, false);

      bulbMat = new StandardMaterial('qdBulb', s);
      bulbMat.disableLighting = true;
      bulbMat.emissiveColor = COL.white;
      mats.push(bulbMat);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        for (const dy of [-1.55, 1.55]) {
          const b = MeshBuilder.CreateIcoSphere('qdBulbMesh', { radius: 0.16, subdivisions: 1, flat: true }, s);
          b.position.set(ox + Math.sin(a) * 2.15, ly + dy + 0.22, oz + Math.cos(a) * 2.15);
          b.material = bulbMat;
          b.isPickable = false;
          bulbs.push(b);
        }
      }

      // a soft glow disc behind the lamp (billboard), visible when lit
      haloMat = new StandardMaterial('qdHalo', s);
      haloMat.disableLighting = true;
      haloMat.emissiveColor = COL.go;
      haloMat.alpha = 0;
      haloMat.fogEnabled = false;
      mats.push(haloMat);
      halo = MeshBuilder.CreateDisc('qdHaloMesh', { radius: 3.6, tessellation: 8 }, s);
      halo.position.set(ox, ly, oz);
      halo.billboardMode = Mesh.BILLBOARDMODE_ALL;
      halo.isPickable = false;
      halo.material = haloMat;

      // display on the lamp, always facing the camera
      signTex = new DynamicTexture('qdSign', { width: 1024, height: 512 }, s, true);
      signTex.hasAlpha = true;
      signMat = new StandardMaterial('qdSignMat', s);
      signMat.diffuseTexture = signTex;
      signMat.emissiveColor = Color3.White();
      signMat.disableLighting = true;
      signMat.useAlphaFromDiffuseTexture = true;
      signMat.fogEnabled = false;
      mats.push(signMat);
      sign = MeshBuilder.CreatePlane('qdSignPlane', { width: 5.2, height: 2.6 }, s);
      sign.position.set(ox, ly, oz);
      // drawn on top of the lamp (it sits inside it), so it reads like a display on the tower
      sign.renderingGroupId = 1;
      sign.billboardMode = Mesh.BILLBOARDMODE_Y;
      sign.material = signMat;
      sign.isPickable = false;
      drawSign([{ text: 'Achtung …', color: '#ffffff', size: 130 }], 'rgba(40,52,90,0.85)');

      // beacons on the front edge of every pedestal (towards the tower)
      for (let i = 0; i < 8; i++) {
        const a = pedestalAngle(i);
        const r = QUICKDRAW.pedestalRadius - 1.05;
        const m = new StandardMaterial('qdBeacon', s);
        m.diffuseColor = COL.idle;
        m.emissiveColor = COL.idle.scale(0.4);
        mats.push(m);
        const mesh = MeshBuilder.CreateCylinder('qdBeaconMesh', { diameter: 0.5, height: 0.35, tessellation: 6 }, s);
        mesh.position.set(ox + Math.sin(a) * r, oy + 0.6, oz + Math.cos(a) * r);
        mesh.material = m;
        mesh.isPickable = false;
        beacons.push({ mesh, mat: m, pop: new Spring(5, 0.35, 1) });
      }
    },

    state(_ctx, s) {
      st = s as QdState;
    },

    event(ctx, e) {
      const ev = e as { k: string; id?: number; ms?: number; pl?: number; pts?: number; c?: 'y' | 'r'; fake?: boolean };
      switch (ev.k) {
        case 'round':
          st = { ...st, r: (e as { r: number }).r, ph: 'wait', fk: '', fs: [], cl: [] };
          ctx.audio.play('select', { gain: 0.8 });
          punch.impulse(-1.5);
          break;
        case 'fake':
          st = { ...st, fk: ev.c ?? 'y' };
          ctx.audio.play('reveal', { gain: 0.6, pitch: 0.7 });
          punch.impulse(2);
          break;
        case 'unfake':
          st = { ...st, fk: '' };
          break;
        case 'go':
          st = { ...st, ph: 'go', fk: '' };
          ctx.audio.play('reveal', { gain: 1, pitch: 1.25 });
          ctx.audio.play('turn', { gain: 0.9 });
          punch.impulse(5);
          break;
        case 'fs':
          if (ev.id === undefined || !ctx.isLocal(ev.id)) ctx.audio.play('click', { gain: 0.3, pitch: 0.6 }); // a local player's: its SeatView
          if (ev.id !== undefined) { st = { ...st, fs: [...st.fs, ev.id] }; beacons[pedestalOf(ctx, ev.id)]?.pop.impulse(6); }
          break;
        case 'click':
          if (ev.id === undefined) break;
          st = { ...st, cl: [...st.cl, [ev.id, ev.ms ?? 0, ev.pl ?? 0]] };
          beacons[pedestalOf(ctx, ev.id)]?.pop.impulse(8);
          if (!ctx.isLocal(ev.id)) ctx.audio.play('hitMarker', { gain: 0.35, pitch: 0.8 + (ev.pl ?? 1) * 0.1 });
          break;
        case 'res': {
          const r = e as { cl: [number, number, number][]; fs: number[] };
          st = { ...st, ph: 'res', cl: r.cl, fs: r.fs };
          const win = r.cl[0];
          if (win && !ctx.isLocal(win[0])) { // a local winner: confetti in front of them from its SeatView
            const p = ctx.posOf(win[0]);
            if (p) ctx.effects.confetti({ x: p.x, y: p.y - 1, z: p.z });
          }
          break;
        }
      }
    },

    update(ctx, dt) {
      clock += dt;
      if (!lampMat || !bulbMat || !haloMat) return;
      const ph = st.ph;
      // lamp colour
      let c: Color3, glow: number, haloA = 0;
      if (st.fk) { c = st.fk === 'r' ? COL.r : COL.y; glow = 0.9; haloA = 0.35; }
      else if (ph === 'go') { c = COL.go; glow = 1.0; haloA = 0.45 + Math.sin(clock * 20) * 0.1; }
      else if (ph === 'wait') { c = COL.wait; glow = 0.25 + Math.sin(clock * 3) * 0.08; }
      else if (ph === 'res' && st.cl.length) { c = COL.go; glow = 0.4; }
      else { c = COL.idle; glow = 0.35; }
      lampMat.diffuseColor = c;
      lampMat.emissiveColor = c.scale(glow);
      haloMat.emissiveColor = c;
      haloMat.alpha = haloA;
      // bulbs: chase lights while waiting, solid while lit
      const lit = ph === 'go' || st.fk !== '';
      bulbMat.emissiveColor = lit ? c : COL.white.scale(ph === 'wait' ? 0.35 : 0.8);
      for (let i = 0; i < bulbs.length; i++) {
        const on = lit || (Math.floor(clock * (ph === 'wait' ? 6 : 3)) + (i >> 1)) % 4 === 0;
        bulbs[i].scaling.setAll(on ? 1.25 : 0.7);
      }
      const k = punch.update(dt);
      lamp?.scaling.set(1 + (k - 1) * 0.12, k, 1 + (k - 1) * 0.12);

      // soft ticking while waiting
      if (ph === 'wait') {
        tickT += dt;
        if (tickT > 0.5) { tickT = 0; ctx.audio.play('click', { gain: 0.12, pitch: 0.7 }); }
      } else tickT = 0;

      // sign
      if (st.fk) drawSign([{ text: st.fk === 'r' ? 'STOPP!' : 'JETZT?', color: st.fk === 'r' ? '#ff5050' : '#ffd21f', size: 210 }], 'rgba(30,30,40,0.9)');
      else if (ph === 'go') drawSign([{ text: 'JETZT!', color: '#3dff6e', size: 240 }], 'rgba(10,60,25,0.92)');
      else if (ph === 'wait') drawSign([{ text: `Runde ${st.r}/${st.n}`, color: '#c9d4ff', size: 80 }, { text: 'Warten …', color: '#ffffff', size: 150 }], 'rgba(30,38,70,0.88)');
      else if (ph === 'res') drawSign(resultLines(ctx), 'rgba(30,38,70,0.9)');
      else drawSign([{ text: st.r ? `Runde ${st.r + 1}/${st.n}` : 'Achtung …', color: '#ffffff', size: 140 }, { text: 'Bereit machen', color: '#ffd36e', size: 80 }], 'rgba(40,52,90,0.85)');

      // pedestal beacons
      const parts = ctx.meta().participants;
      for (let i = 0; i < beacons.length; i++) {
        const b = beacons[i];
        const id = parts[i] as number | undefined;
        let bc = COL.idle, g = 0.3;
        if (id !== undefined) {
          const cl = st.cl.find((x) => x[0] === id);
          if (st.fs.includes(id)) { bc = COL.r; g = 0.9; }
          else if (cl) { bc = COL.go; g = 0.6 + (cl[2] === 1 ? 0.4 : 0); }
          else if (ph === 'go') { bc = COL.y; g = 0.5 + Math.sin(clock * 16) * 0.2; }
          else { bc = colorOf(ctx, id); g = 0.35; }
        }
        b.mat.diffuseColor = bc;
        b.mat.emissiveColor = bc.scale(g);
        const p = b.pop.update(dt);
        b.mesh.scaling.set(p, Math.max(0.2, 2 - p), p);
      }
    },

    /** one local player: own screen flash, own result + sounds, HUD line */
    seat(): SeatView {
      let flashEl: HTMLDivElement | null = null;
      let flash = 0;
      let flashColor = '60,255,120';
      /** my result this round: '' | 'fs' | ms */
      let myLast = '';
      const setFlash = (rgb: string, amount: number) => { flashColor = rgb; flash = Math.max(flash, amount); };
      return {
        mount(sc) {
          flashEl = document.createElement('div');
          flashEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;z-index:5;';
          sc.hudRoot.appendChild(flashEl);
        },

        event(sc, e) {
          const ev = e as { k: string; id?: number; ms?: number; pl?: number; pts?: number; c?: 'y' | 'r' };
          switch (ev.k) {
            case 'round': myLast = ''; break;
            case 'fake': setFlash(ev.c === 'r' ? '255,60,60' : '255,210,40', 0.35); break;
            case 'go': setFlash('60,255,120', 0.75); break;
            case 'fs':
              if (ev.id !== sc.myId) break;
              myLast = 'fs';
              sc.audio.play('coinLoss', { gain: 0.9 });
              sc.audio.play('damage', { gain: 0.35 });
              setFlash('255,40,40', 0.6);
              break;
            case 'click':
              if (ev.id !== sc.myId) break;
              myLast = String(ev.ms);
              sc.audio.play(ev.pl === 1 ? 'trophy' : (ev.pts ?? 0) > 0 ? 'coin' : 'click', { gain: 0.8 });
              break;
            case 'res': {
              const win = (e as { cl: [number, number, number][] }).cl[0];
              if (win && win[0] === sc.myId) {
                const p = sc.eye().pos;
                const d = sc.eye().dir;
                sc.effects.confetti({ x: p.x + d.x * 3, y: p.y - 2.5, z: p.z + d.z * 3 });
              }
              break;
            }
          }
        },

        update(_sc, dt) {
          if (!flashEl) return;
          flash = Math.max(0, flash - dt * 1.6);
          flashEl.style.opacity = flash.toFixed(3);
          if (flash > 0) flashEl.style.background = `radial-gradient(ellipse at center, rgba(${flashColor},0.15) 30%, rgba(${flashColor},0.9) 100%)`;
        },

        action(sc, a) {
          if (a !== 'fire') return;
          sc.audio.play('click', { gain: 0.6 });
        },

        hud(sc) {
          if (sc.meta().out.includes(sc.myId)) return 'Du schaust zu';
          const pts = sc.meta().scores[sc.myId] ?? 0;
          const round = st.r ? `Runde ${st.r}/${st.n}` : 'Gleich geht es los';
          const mine = st.cl.find((c) => c[0] === sc.myId);
          if (st.fs.includes(sc.myId) || myLast === 'fs') return `${round} · Fehlstart! −1 · ${pts} Punkte`;
          if (mine) return `${round} · Deine Zeit: ${mine[1]} ms · Platz ${mine[2]} · ${pts} Punkte`;
          if (st.ph === 'go') return 'JETZT! KLICK!';
          if (st.ph === 'wait') return `${round} · Warte … nicht zu früh klicken! · ${pts} Punkte`;
          if (st.ph === 'res') return `${round} · Zu langsam · ${pts} Punkte`;
          return `${round} · ${pts} Punkte`;
        },

        dispose() { flashEl?.remove(); flashEl = null; },
      };
    },

    dispose(ctx) {
      if (lamp) { ctx.shadow.removeShadowCaster(lamp, false); lamp.dispose(); }
      for (const b of bulbs) b.dispose();
      for (const b of beacons) b.mesh.dispose();
      halo?.dispose();
      sign?.dispose();
      signTex?.dispose();
      for (const m of mats) m.dispose();
      bulbs.length = 0; beacons.length = 0; mats.length = 0;
      lamp = null; halo = null; sign = null; signTex = null;
    },
  };
}
