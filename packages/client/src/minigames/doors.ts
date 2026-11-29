import { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial, TransformNode } from '@babylonjs/core';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { DOORS, DOOR_COLORS } from '@party/shared/minigames/doors.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

interface DState { p: 'pick' | 'reveal' | 'drop'; e: number; r: number; a: number[]; c: Record<string, number>; tr: number[] }

const BASE = DOOR_COLORS.map((h) => Color3.FromHexString(h));
const RED = new Color3(1, 0.15, 0.1), GREEN = new Color3(0.2, 1, 0.3), WHITE = new Color3(1, 1, 0.9), DARK = new Color3(0.12, 0.12, 0.12);

interface Door {
  hinge: TransformNode;
  angle: number;
  lamps: Mesh[];
  lampMat: StandardMaterial;
  tex: DynamicTexture;
  signKey: string;
}

/**
 * Türchen-Glück view: swinging door leaves, number signs, chase-light drumroll, red/green reveal, spiky pit.
 * Split-screen ready: doors, lamps, signs and ticking are shared; every local player (SeatView) has its own
 * pick / win / lose sounds, confetti and HUD line.
 */
export function createDoorsView(): MinigameView {
  const own: Mesh[] = [];
  const nodes: TransformNode[] = [];
  const mats: StandardMaterial[] = [];
  const doors: Door[] = [];
  let panels: number[] = [];
  let st: DState | null = null;
  let t = 0, lastTick = -1, flash = 0;

  const mat = (ctx: MgViewContext, name: string, c: string | Color3, emissive = 0) => {
    const m = new StandardMaterial(name, ctx.scene);
    const col = typeof c === 'string' ? Color3.FromHexString(c) : c;
    m.diffuseColor = col.clone();
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    m.emissiveColor = col.scale(emissive);
    mats.push(m);
    return m;
  };

  const drawSign = (k: number) => {
    const d = doors[k];
    const idx = st ? st.a.indexOf(k) : -1;
    const inside = st ? Object.values(st.c).filter((s) => s === k).length : 0;
    const key = `${idx}:${inside}`;
    if (key === d.signKey) return;
    d.signKey = key;
    const g = d.tex.getContext() as CanvasRenderingContext2D;
    g.clearRect(0, 0, 256, 160);
    g.fillStyle = idx >= 0 ? DOOR_COLORS[k] : '#8a8478';
    g.beginPath();
    g.roundRect(8, 8, 240, 144, 26);
    g.fill();
    g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke();
    g.fillStyle = '#ffffff';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 104px sans-serif';
    g.fillText(idx >= 0 ? String(idx + 1) : '✕', 128, inside > 0 ? 66 : 84);
    if (inside > 0 && idx >= 0) {
      g.font = 'bold 32px sans-serif';
      g.fillText(`${inside} drin`, 128, 132);
    }
    d.tex.update();
  };

  const myChoice = (ctx: MgViewContext) => (st ? st.c[String(ctx.myId)] : undefined);

  return {
    mount(ctx) {
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      panels = DOORS.slots.map((_, k) => ctx.arena.objects.findIndex((o) => o.tag === 'panel:' + k));
      const knobMat = mat(ctx, 'drKnob', '#ffd36e', 0.3);
      DOORS.slots.forEach((sx, k) => {
        const x = ox + sx;
        // door leaf on a hinge (left side), swings open towards the start platform
        const hinge = new TransformNode('drHinge' + k, ctx.scene);
        hinge.position.set(x - DOORS.halfW, oy, oz - 0.25);
        nodes.push(hinge);
        const leafMat = mat(ctx, 'drLeaf' + k, DOOR_COLORS[k], 0.08);
        const leaf = MeshBuilder.CreateBox('drLeaf', { width: DOORS.halfW * 2 - 0.04, height: DOORS.height - 0.04, depth: 0.12 }, ctx.scene);
        leaf.parent = hinge;
        leaf.position.set(DOORS.halfW, DOORS.height / 2, 0);
        leaf.material = leafMat;
        // panels on the leaf (lighter insets)
        const insetMat = mat(ctx, 'drInset' + k, Color3.FromHexString(DOOR_COLORS[k]).scale(1.15), 0.12);
        for (const [py, h] of [[0.85, 1.1], [2.15, 1.1]] as const) {
          for (const side of [-1, 1]) {
            const inset = MeshBuilder.CreateBox('drInset', { width: 1.6, height: h, depth: 0.04 }, ctx.scene);
            inset.parent = leaf;
            inset.position.set(0, py - DOORS.height / 2, side * 0.07);
            inset.material = insetMat;
            own.push(inset);
          }
        }
        const knob = MeshBuilder.CreateSphere('drKnob', { diameter: 0.18, segments: 4 }, ctx.scene);
        knob.parent = leaf;
        knob.position.set(DOORS.halfW - 0.3, 0.1, 0.12);
        knob.material = knobMat;
        for (const m of [leaf, knob]) { m.isPickable = false; ctx.shadow.addShadowCaster(m, false); own.push(m); }
        // number sign above the door
        const tex = new DynamicTexture('drSign' + k, { width: 256, height: 160 }, ctx.scene, true);
        tex.hasAlpha = true;
        const sm = new StandardMaterial('drSignMat' + k, ctx.scene);
        sm.diffuseTexture = tex;
        sm.emissiveColor = new Color3(0.55, 0.55, 0.55);
        sm.specularColor = Color3.Black();
        sm.useAlphaFromDiffuseTexture = true;
        mats.push(sm);
        const sign = MeshBuilder.CreatePlane('drSign', { width: 1.6, height: 1.0 }, ctx.scene);
        sign.position.set(x, oy + DOORS.height + 0.78, oz + 0.14);
        sign.rotation.y = Math.PI;
        sign.material = sm;
        sign.isPickable = false;
        own.push(sign);
        // two lamps next to the sign
        const lampMat = mat(ctx, 'drLamp' + k, DOOR_COLORS[k], 0.6);
        const lamps: Mesh[] = [];
        for (const side of [-1, 1]) {
          const l = MeshBuilder.CreateSphere('drLamp', { diameter: 0.34, segments: 4 }, ctx.scene);
          l.convertToFlatShadedMesh();
          l.position.set(x + side * 1.15, oy + DOORS.height + 0.78, oz + 0.22);
          l.material = lampMat;
          l.isPickable = false;
          own.push(l);
          lamps.push(l);
        }
        doors.push({ hinge, angle: 0, lamps, lampMat, tex, signKey: '' });
        drawSign(k);
      });

      // --- the pit below the corridors: dark floor with glowing spikes ---
      const pitMat = mat(ctx, 'drPit', '#3a2a3a', 0.2);
      const pit = MeshBuilder.CreateBox('drPit', { width: 24, height: 0.5, depth: 12 }, ctx.scene);
      pit.position.set(ox, oy - 9, oz - 4);
      pit.material = pitMat;
      pit.isPickable = false;
      own.push(pit);
      const spikeMat = mat(ctx, 'drSpike', '#ff5a5f', 0.5);
      for (let i = 0; i < 40; i++) {
        const s = MeshBuilder.CreateCylinder('drSpike', { diameterTop: 0, diameterBottom: 0.7, height: 1.4 + (i % 3) * 0.3, tessellation: 4 }, ctx.scene);
        s.position.set(ox - 11 + (i % 10) * 2.4 + ((i / 10) | 0) % 2 * 1.2, oy - 8.2, oz + 1 - ((i / 10) | 0) * 2.6);
        s.material = spikeMat;
        s.isPickable = false;
        own.push(s);
      }
    },

    state(_ctx, s) {
      st = s as DState;
      for (let k = 0; k < doors.length; k++) drawSign(k);
    },

    event(ctx, e) {
      const ev = e as { k: string; id?: number; s?: number; tr?: number[]; safe?: number[] };
      const { x: ox, y: oy, z: oz } = ARENA_ORIGIN;
      if (ev.k === 'pick') {
        if (ev.id !== undefined && !ctx.isLocal(ev.id)) ctx.audio.play('click', { gain: 0.3, at: ctx.posOf(ev.id) });
      } else if (ev.k === 'reveal') {
        ctx.audio.play('reveal', { gain: 0.7, pitch: 0.8 });
        lastTick = -1;
      } else if (ev.k === 'drop') {
        flash = 1;
        for (const k of ev.tr ?? []) {
          const at = { x: ox + DOORS.slots[k], y: oy, z: oz - 3 };
          ctx.audio.play('trapHit', { at, gain: 0.9, pitch: 0.5 });
          ctx.audio.play('diceHit', { at, gain: 0.6, pitch: 0.5 });
        }
      } else if (ev.k === 'round') {
        ctx.audio.play('hop', { gain: 0.6, pitch: 1.2 });
      }
    },

    update(ctx, dt) {
      t += dt;
      flash = Math.max(0, flash - dt * 0.8);
      const off = ctx.meta().off;
      const pt = ctx.playTime();
      // the closable panels are drawn by our door leaves instead
      for (const i of panels) { const m = ctx.meshes[i]; if (m && m.isEnabled()) m.setEnabled(false); }
      const p = st?.p;
      const rem = st ? st.e - pt : 0;
      doors.forEach((d, k) => {
        const open = off.includes(panels[k]);
        const target = open ? (-100 * Math.PI) / 180 : 0;
        d.angle += (target - d.angle) * Math.min(1, dt * (open ? 5 : 9));
        // a little rattle during the drumroll
        const rattle = p === 'reveal' ? Math.sin(t * 40 + k * 2) * 0.015 : 0;
        d.hinge.rotation.y = d.angle + rattle;
        // lamps
        const activeIdx = st ? st.a.indexOf(k) : -1;
        const c = d.lampMat.emissiveColor;
        if (activeIdx < 0) { c.copyFrom(DARK); d.lampMat.diffuseColor.copyFrom(DARK); return; }
        const base = BASE[k];
        if (p === 'reveal' && st) {
          // chase light running over the active doors, getting faster
          const prog = 1 - Math.max(0, rem) / 2.2;
          const speed = 4 + prog * prog * 18;
          const lit = Math.floor(t * speed) % st.a.length === activeIdx;
          if (lit) c.copyFrom(WHITE); else base.scaleToRef(0.25, c);
        } else if (p === 'drop' && st) {
          const trap = st.tr.includes(k);
          const blink = trap ? (Math.sin(t * 18) > 0 ? 1 : 0.3) : 1;
          (trap ? RED : GREEN).scaleToRef(blink, c);
        } else {
          const pulse = rem < 2 ? 0.6 + 0.4 * Math.sin(t * 16) : 0.7;
          base.scaleToRef(pulse, c);
        }
        d.lampMat.diffuseColor.copyFrom(c);
        for (const l of d.lamps) l.scaling.setAll(1 + (p === 'drop' ? flash * 0.4 : 0));
      });
      // ticking: last 3 s of the pick phase, and the drumroll
      if (st && p === 'pick' && rem > 0 && rem < 3.05) {
        const tick = Math.ceil(rem);
        if (tick !== lastTick && lastTick !== -1) ctx.audio.play('click', { gain: 0.7, pitch: 1 + (3 - tick) * 0.2 });
        lastTick = tick;
      } else if (st && p === 'reveal' && rem > 0) {
        const prog = 1 - rem / 2.2;
        const step = 0.22 - prog * 0.16;
        const tick = Math.floor((2.2 - rem) / step);
        if (tick !== lastTick) ctx.audio.play('click', { gain: 0.35 + prog * 0.4, pitch: 0.6 + prog * 0.6 + (tick % 2) * 0.1 });
        lastTick = tick;
      } else lastTick = -1;
    },

    /** one local player: own pick / result sounds + confetti, HUD line */
    seat(): SeatView {
      return {
        event(sc, e) {
          const ev = e as { k: string; id?: number; tr?: number[] };
          if (ev.k === 'pick' && ev.id === sc.myId) {
            sc.audio.play('select', { gain: 0.8 });
          } else if (ev.k === 'drop') {
            const mine = myChoice(sc);
            if (mine !== undefined && !sc.meta().out.includes(sc.myId)) {
              if ((ev.tr ?? []).includes(mine)) sc.audio.play('coinLoss', { gain: 0.8 });
              else {
                sc.audio.play('coin', { gain: 0.9 });
                const p = sc.eye().pos;
                sc.effects.confetti({ x: p.x, y: p.y - 1.5, z: p.z - 1.5 });
              }
            }
          } else if (ev.k === 'late' && ev.id === sc.myId) {
            sc.audio.play('damage', { gain: 0.8 });
          }
        },

        hud(sc) {
          if (sc.meta().out.includes(sc.myId)) return 'Ausgeschieden – schau zu!';
          if (!st || sc.playTime() < 0) return 'Gleich öffnen sich die Türen…';
          const mine = myChoice(sc);
          if (st.p === 'pick') {
            const rem = Math.max(0, Math.ceil(st.e - sc.playTime()));
            if (mine !== undefined) return `Tür ${st.a.indexOf(mine) + 1} gewählt · ${rem} s`;
            return `Wähle eine Tür! ${rem} s`;
          }
          if (st.p === 'reveal') return 'Trommelwirbel…';
          if (mine !== undefined && st.tr.includes(mine)) return 'Pech gehabt!';
          return 'Glück gehabt!';
        },
      };
    },

    dispose(ctx) {
      for (const m of own) { ctx.shadow.removeShadowCaster(m, false); m.dispose(); }
      own.length = 0;
      for (const n of nodes) n.dispose();
      nodes.length = 0;
      for (const d of doors) d.tex.dispose();
      doors.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
    },
  };
}
