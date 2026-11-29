import { AbstractMesh, Color3, Mesh, MeshBuilder, StandardMaterial, TransformNode, type Scene } from '@babylonjs/core';
import { HOTPOTATO } from '@party/shared/minigames/hotpotato.ts';
import type { MinigameView, SeatView } from './types.ts';
import { Boom } from './coinrain.ts';

interface HpState { h: number; u: number; r: number; m?: [number, number] }

/** seconds between ticks per urgency level */
const TICK = [0.7, 0.45, 0.25, 0.12];

/**
 * Bombenpost: the bomb floats above the holder (or sits in your hands), ticks faster and faster.
 * Split-screen ready: the floating bomb, ring, mailbox and ticking are shared (the floating bomb is hidden
 * in a local holder's own view); every local player (SeatView) has its own bomb in the hands, "got it"
 * feedback and HUD line.
 */
export function createHotpotatoView(): MinigameView {
  let st: HpState = { h: -1, u: 0, r: 0 };
  let bomb: TransformNode | null = null, spark: Mesh | null = null, ring: Mesh | null = null;
  let mail: TransformNode | null = null, beam: Mesh | null = null;
  let boom: Boom | null = null;
  const mats: StandardMaterial[] = [];
  let t = 0, nextTick = 0, flash = 0, pop = 0;
  /** local holder the floating bomb is currently hidden for (-1 = none) */
  let hiddenFor = -1;
  let bombMats: StandardMaterial[] = [];
  /** layer masks of the floating bomb + ring before any hideFor */
  const baseMask = new Map<AbstractMesh, number>();

  const mkMat = (scene: Scene, c: string, emissive: number, unlit = false) => {
    const m = new StandardMaterial('hpMat', scene);
    m.diffuseColor = Color3.FromHexString(c);
    m.emissiveColor = Color3.FromHexString(c).scale(emissive);
    m.specularColor = new Color3(0.35, 0.35, 0.4);
    m.disableLighting = unlit;
    mats.push(m);
    return m;
  };
  /** bomb model (materials shared between the floating bomb and every seat's bomb in the hands) */
  const buildBomb = (scene: Scene) => {
    const [mBall, mBand, mCap, mFuse, mSpark] = bombMats;
    const root = new TransformNode('hpBomb', scene);
    const ball = MeshBuilder.CreateIcoSphere('hpBall', { radius: 0.34, subdivisions: 1 }, scene);
    ball.material = mBall; ball.parent = root;
    const band = MeshBuilder.CreateCylinder('hpBand', { height: 0.12, diameter: 0.7, tessellation: 8 }, scene);
    band.material = mBand; band.parent = root;
    const cap = MeshBuilder.CreateCylinder('hpCap', { height: 0.12, diameter: 0.22, tessellation: 6 }, scene);
    cap.material = mCap; cap.position.y = 0.36; cap.parent = root;
    const fuse = MeshBuilder.CreateCylinder('hpFuse', { height: 0.22, diameter: 0.06, tessellation: 5 }, scene);
    fuse.material = mFuse; fuse.position.set(0.04, 0.5, 0); fuse.rotation.z = -0.4; fuse.parent = root;
    const sp = MeshBuilder.CreateIcoSphere('hpSpark', { radius: 0.09, subdivisions: 1 }, scene);
    sp.material = mSpark; sp.position.set(0.1, 0.62, 0); sp.parent = root;
    for (const m of [ball, band, cap, fuse, sp]) { m.isPickable = false; }
    root.setEnabled(false);
    return { root, spark: sp };
  };
  const wobble = () => 1 + st.u * 0.04 * Math.sin(t * 40) + pop * 0.4;

  return {
    mount(ctx) {
      const scene = ctx.scene;
      const mk = (c: string, emissive: number, unlit = false) => mkMat(scene, c, emissive, unlit);
      boom = new Boom(scene);
      bombMats = [mk('#2b2f3a', 0.05), mk('#ff5a5f', 0.3), mk('#9aa3b2', 0.1), mk('#c9a36b', 0.1), mk('#ffe066', 1, true)];
      const b = buildBomb(scene);
      bomb = b.root;
      spark = b.spark;
      // warning ring around the holder's feet
      ring = MeshBuilder.CreateTorus('hpRing', { diameter: HOTPOTATO.passDist * 2, thickness: 0.08, tessellation: 16 }, scene);
      ring.material = mk('#ff3b3b', 1, true);
      ring.isPickable = false;
      ring.setEnabled(false);
      for (const m of [...bomb.getChildMeshes(), ring]) baseMask.set(m, m.layerMask);
      // solo mode mailbox: red post box + light beam
      mail = new TransformNode('hpMail', scene);
      const post = MeshBuilder.CreateBox('hpPost', { width: 0.15, height: 1, depth: 0.15 }, scene);
      post.material = mk('#5d6470', 0.05); post.position.y = 0.5; post.parent = mail;
      const box = MeshBuilder.CreateBox('hpBox', { width: 0.7, height: 0.6, depth: 0.5 }, scene);
      box.material = mk('#ffc531', 0.3); box.position.y = 1.2; box.parent = mail;
      const lid = MeshBuilder.CreateCylinder('hpLid', { height: 0.7, diameter: 0.5, tessellation: 6 }, scene);
      lid.material = mk('#ffc531', 0.3); lid.rotation.z = Math.PI / 2; lid.position.y = 1.5; lid.parent = mail;
      const slot = MeshBuilder.CreateBox('hpSlot', { width: 0.4, height: 0.06, depth: 0.52 }, scene);
      slot.material = mk('#2b2f3a', 0); slot.position.y = 1.3; slot.parent = mail;
      beam = MeshBuilder.CreateCylinder('hpBeam', { height: 14, diameterTop: 1.4, diameterBottom: 2.6, tessellation: 8 }, scene);
      const bm = mk('#fff2a6', 1, true); bm.alpha = 0.18;
      beam.material = bm; beam.position.y = 7; beam.parent = mail;
      for (const m of [post, box, lid, slot, beam]) m.isPickable = false;
      for (const m of [post, box, lid]) ctx.shadow.addShadowCaster(m, false);
      mail.setEnabled(false);
    },

    state(_ctx, s) {
      const n = s as HpState;
      if (n.h !== st.h) pop = 1;
      st = n;
    },

    event(ctx, e) {
      const ev = e as { k: string; id: number; from: number; to: number; x: number; y: number; z: number };
      if (ev.k === 'new') {
        st = { ...st, h: ev.id };
        pop = 1;
        ctx.audio.play('reveal', { gain: 0.7 });
        nextTick = t + 0.3;
      } else if (ev.k === 'pass') {
        st = { ...st, h: ev.to };
        pop = 1;
        // a local giver / receiver gets its own sound in its SeatView
        if (!ctx.isLocal(ev.to) && !ctx.isLocal(ev.from)) ctx.audio.play('select', { at: ctx.posOf(ev.to), gain: 0.6 });
      } else if (ev.k === 'boom') {
        if (st.h === ev.id) st = { ...st, h: -1 };
        const p = { x: ev.x, y: ev.y + 0.6, z: ev.z };
        boom?.fire(p, HOTPOTATO.blastRadius);
        ctx.audio.play('shotgun', { at: p, gain: 1, pitch: 0.4 });
        ctx.audio.play('trapHit', { at: p, gain: 0.7, pitch: 0.5 });
      } else if (ev.k === 'mail') {
        if (st.h === ev.id) st = { ...st, h: -1 };
        ctx.audio.play('coin', { gain: 0.9 });
        ctx.audio.play('itemGet', { gain: 0.6 });
        ctx.effects.confetti({ x: ev.x, y: ctx.arena.spawns[0].y - 1.2, z: ev.z });
      }
    },

    update(ctx, dt) {
      t += dt;
      boom?.update(dt);
      flash = Math.max(0, flash - dt * 6);
      pop = Math.max(0, pop - dt * 3);
      const playing = ctx.meta().stage === 'play';
      const h = playing ? st.h : -1;
      const local = h >= 0 && ctx.isLocal(h);
      const hp = h >= 0 ? ctx.posOf(h) : undefined;
      if (!bomb || !ring || !spark || !mail || !beam) return;
      // a local holder has the bomb in the hands (SeatView): hide the floating one in their own view
      if (hiddenFor !== (local ? h : -1) || (hiddenFor >= 0 && !ctx.isLocal(hiddenFor))) {
        // back to the full layer mask (also right if that seat left meanwhile), then hide for the new holder
        for (const [m, mask] of baseMask) m.layerMask = mask;
        hiddenFor = local ? h : -1;
        if (hiddenFor >= 0) { ctx.hideFor(bomb, hiddenFor); ctx.hideFor(ring, hiddenFor); }
      }
      if (h < 0 || (!local && !hp)) {
        bomb.setEnabled(false);
        ring.setEnabled(false);
      } else {
        if (hp) {
          bomb.setEnabled(true);
          bomb.position.set(hp.x, hp.y + 1.9 + Math.sin(t * 5) * 0.07, hp.z);
          bomb.scaling.setAll(1.1 * wobble());
          ring.setEnabled(true);
          ring.position.set(hp.x, hp.y - 0.85, hp.z);
          ring.scaling.setAll(1 + Math.sin(t * 8) * 0.05);
        } else { bomb.setEnabled(false); ring.setEnabled(false); }
        bomb.rotation.y = t * 1.5;
        // ticking: faster with urgency, spark flashes with every tick
        if (t >= nextTick) {
          nextTick = t + TICK[Math.min(3, st.u)];
          flash = 1;
          const pitch = 1 + st.u * 0.18;
          if (local) ctx.audio.play('click', { gain: 0.55 + st.u * 0.15, pitch });
          else ctx.audio.play('click', { at: hp, gain: 0.4, pitch });
        }
        spark.scaling.setAll(0.7 + flash * 1.1);
      }
      // solo mailbox
      if (playing && st.m) {
        mail.setEnabled(true);
        mail.position.set(st.m[0], ctx.arena.spawns[0].y - 1.2, st.m[1]);
        mail.rotation.y = t * 0.6;
        beam.scaling.set(1 + Math.sin(t * 3) * 0.08, 1, 1 + Math.sin(t * 3) * 0.08);
      } else mail.setEnabled(false);
    },

    /** one local player: the bomb in its own hands, "got it" feedback, HUD line */
    seat(): SeatView {
      let hand: { root: TransformNode; spark: Mesh } | null = null;
      let gotItFlash = 0;
      return {
        mount(sc) {
          hand = buildBomb(sc.scene);
          sc.onlyMe(hand.root);
        },

        event(sc, e) {
          const ev = e as { k: string; id: number; from: number; to: number };
          if (ev.k === 'new' && ev.id === sc.myId) {
            sc.audio.play('trapSet', { gain: 0.8 });
            gotItFlash = 1.2;
          } else if (ev.k === 'pass') {
            if (ev.to === sc.myId) { sc.audio.play('damage', { gain: 0.6 }); sc.audio.play('trapSet', { gain: 0.8 }); gotItFlash = 1.2; }
            else if (ev.from === sc.myId) sc.audio.play('heal', { gain: 0.7 });
          }
        },

        update(sc, dt) {
          gotItFlash = Math.max(0, gotItFlash - dt);
          if (!hand) return;
          const mine = sc.meta().stage === 'play' && st.h === sc.myId;
          hand.root.setEnabled(mine);
          if (!mine) return;
          // held in front of the camera, bottom right
          const e = sc.eye();
          const d = e.dir, len = Math.hypot(d.x, d.z) || 1;
          const rx = d.z / len, rz = -d.x / len;
          hand.root.position.set(e.pos.x + d.x * 0.95 + rx * 0.42, e.pos.y + d.y * 0.95 - 0.4, e.pos.z + d.z * 0.95 + rz * 0.42);
          hand.root.scaling.setAll(0.42 * wobble());
          hand.root.rotation.y = t * 1.5;
          hand.spark.scaling.setAll(0.7 + flash * 1.1);
        },

        hud(sc) {
          const m = sc.meta();
          if (m.stage !== 'play' || !m.participants.includes(sc.myId)) return '';
          if (m.out.includes(sc.myId)) return 'Du bist raus – schau zu!';
          const solo = m.participants.length === 1;
          if (st.h === sc.myId) {
            if (solo) return `💣 Bring die Bombe zum Briefkasten! (${m.scores[sc.myId] ?? 0} zugestellt)`;
            return gotItFlash > 0 && Math.sin(t * 20) > 0 ? '💣 DU HAST DIE BOMBE – GIB SIE WEITER!' : '💣 Du hast die Bombe – gib sie weiter!';
          }
          if (st.h >= 0) return `💣 ${sc.name(st.h)} hat die Bombe – lauf weg!`;
          const alive = m.participants.length - m.out.length;
          return solo ? 'Gleich kommt die nächste Bombe …' : `Gleich kommt die nächste Bombe … (noch ${alive} im Spiel)`;
        },

        dispose() {
          hand?.root.dispose();
          hand = null;
        },
      };
    },

    dispose(ctx) {
      if (mail) for (const m of mail.getChildMeshes()) ctx.shadow.removeShadowCaster(m, false);
      bomb?.dispose();
      ring?.dispose();
      mail?.dispose();
      boom?.dispose();
      for (const m of mats) m.dispose();
      baseMask.clear();
      hiddenFor = -1;
    },
  };
}
