import { Color3, DirectionalLight, DynamicTexture, HemisphericLight, Mesh, MeshBuilder, PointLight, StandardMaterial, TransformNode, Vector3, type Light } from '@babylonjs/core';
import { STD_LOADOUT, stdWeapon } from '@party/shared/minigames/guns.ts';
import { ROLE_COLOR, ROLE_NAME, TTT, tttTraitors, type TttRole } from '@party/shared/minigames/ttt.ts';
import { ARENA_ORIGIN } from '@party/shared/minigames/types.ts';
import { esc, GunView, type GunState } from './guns.ts';
import type { MgViewContext, MinigameView, SeatView } from './types.ts';

/*
 * Verräter view: the shared gun view (./guns.ts, secret mode, no kill feed for kills) plus
 * - the own role (private event from the server) big after the prep phase + in the match bar (next to
 *   the number of players alive and the detective)
 * - fellow traitors (only for traitors) and the public detective marked over their heads
 * - bodies at death spots (the figure becomes a spectator); identified bodies show name + role
 * - dimmed daylight + two warm lamps inside the mansion (restored on dispose), glowing lamp objects
 * - round end panel with every role
 * Split-screen ready: every local player has their own SeatView with their own secret role (from their
 * own private events), HUD and gun. On a shared screen couch players can peek – accepted.
 */

interface TState extends GunState {
  ph?: number;
  det?: number;
  n?: number;
  b?: Record<string, number[]>;
  rv?: Record<string, TttRole>;
  win?: 'T' | 'I';
}
interface Body { root: TransformNode; label: Mesh; tex: DynamicTexture; mat: StandardMaterial; shown: string }

export function createTttView(): MinigameView {
  let st: TState | null = null;
  let guns: GunView | null = null;
  /** the secret role of each LOCAL player (from that player's private events) */
  const roles = new Map<number, { r: TttRole; mates: Set<number> }>();
  let det = -1;
  let win: 'T' | 'I' | null = null;
  let endRoles: Record<string, TttRole> | null = null;
  const bodies = new Map<number, Body>();
  const mats: StandardMaterial[] = [];
  const meshes: (Mesh | TransformNode)[] = [];
  const lights: PointLight[] = [];
  const dimmed: { l: Light; i: number }[] = [];

  const roleOf = (id: number): TttRole | undefined => endRoles?.[String(id)] ?? st?.rv?.[String(id)] ?? (id === det ? 'D' : undefined);

  const roleTag = (r: TttRole) => `<span class="gh-role" style="--c:${ROLE_COLOR[r]}">${ROLE_NAME[r]}</span>`;

  const drawLabel = (ctx: MgViewContext, id: number, b: Body, r: TttRole | undefined) => {
    const key = r ?? '';
    if (b.shown === key) return;
    b.shown = key;
    b.label.setEnabled(!!r);
    if (!r) return;
    const g = b.tex.getContext() as unknown as CanvasRenderingContext2D;
    g.clearRect(0, 0, 512, 192);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 10;
    g.strokeStyle = 'rgba(15,18,30,0.9)';
    g.font = '800 64px system-ui, sans-serif';
    g.strokeText(ctx.name(id), 256, 56);
    g.fillStyle = '#ffffff';
    g.fillText(ctx.name(id), 256, 56);
    g.font = '900 72px system-ui, sans-serif';
    g.strokeText(ROLE_NAME[r], 256, 136);
    g.fillStyle = ROLE_COLOR[r];
    g.fillText(ROLE_NAME[r], 256, 136);
    b.tex.update();
  };

  const addBody = (ctx: MgViewContext, id: number, p: number[]) => {
    if (bodies.has(id) || p.length < 3) return;
    const s = ctx.scene;
    const root = new TransformNode('tttBody', s);
    root.position.set(p[0], p[1] - 0.9, p[2]);
    root.rotation.y = (id * 2.399) % (Math.PI * 2);
    const m = new StandardMaterial('tttBodyMat', s);
    m.diffuseColor = Color3.FromHexString(ctx.color(id)).scale(0.7);
    m.specularColor = new Color3(0.05, 0.05, 0.05);
    mats.push(m);
    const body = MeshBuilder.CreateIcoSphere('tttBodyB', { radius: 0.42, subdivisions: 1, flat: true }, s);
    body.scaling.set(1, 0.55, 1.15);
    body.position.set(0, 0.25, 0);
    const head = MeshBuilder.CreateIcoSphere('tttBodyH', { radius: 0.32, subdivisions: 1, flat: true }, s);
    head.position.set(0.15, 0.22, 0.78);
    for (const x of [body, head]) { x.material = m; x.parent = root; x.isPickable = false; ctx.shadow.addShadowCaster(x, false); }
    const pm = new StandardMaterial('tttPool', s);
    pm.diffuseColor = new Color3(0.35, 0.03, 0.05);
    pm.specularColor = new Color3(0.2, 0.2, 0.2);
    mats.push(pm);
    const pool = MeshBuilder.CreateCylinder('tttPool', { diameter: 1.7, height: 0.02, tessellation: 9 }, s);
    pool.material = pm;
    pool.parent = root;
    pool.position.y = 0.02;
    pool.isPickable = false;
    const tex = new DynamicTexture('tttLabel', { width: 512, height: 192 }, s, true);
    tex.hasAlpha = true;
    const lm = new StandardMaterial('tttLabelMat', s);
    lm.diffuseTexture = tex;
    lm.emissiveColor = Color3.White();
    lm.disableLighting = true;
    lm.useAlphaFromDiffuseTexture = true;
    lm.fogEnabled = false;
    mats.push(lm);
    const label = MeshBuilder.CreatePlane('tttLabelPlane', { width: 1.6, height: 0.6 }, s);
    label.material = lm;
    label.billboardMode = Mesh.BILLBOARDMODE_ALL;
    label.isPickable = false;
    label.position.set(p[0], p[1] + 0.3, p[2]);
    label.setEnabled(false);
    meshes.push(root, body, head, pool, label);
    const b: Body = { root, label, tex, mat: lm, shown: '-' };
    bodies.set(id, b);
    drawLabel(ctx, id, b, roleOf(id));
  };

  return {
    reloads: true,
    mount(ctx) {
      const s = ctx.scene;
      // opts get the asking seat's context: `c.myId` is that player (and its role)
      guns = new GunView({
        weapon: stdWeapon,
        loadout: STD_LOADOUT,
        respawn: null,
        killFeed: false,
        color: (c, id) => c.color(id),
        markColor: (c, id) => {
          const mine = roles.get(c.myId);
          return mine?.r === 'T' && mine.mates.has(id) ? ROLE_COLOR.T : id === det ? ROLE_COLOR.D : null;
        },
        canFire: (c) => c.playTime() >= TTT.prep && !win,
        maxHp: (c) => (c.myId === det ? TTT.detectiveHp : TTT.hp),
        hpColor: (c) => { const r = roles.get(c.myId)?.r; return r ? ROLE_COLOR[r] : '#b8c2d6'; },
      });
      guns.mount(ctx);
      // ---- dim mansion: less daylight, warm lamps ----
      for (const l of s.lights) {
        if (l instanceof HemisphericLight) { dimmed.push({ l, i: l.intensity }); l.intensity *= 0.5; }
        else if (l instanceof DirectionalLight) { dimmed.push({ l, i: l.intensity }); l.intensity *= 0.55; }
      }
      const { x: ox, z: oz } = ARENA_ORIGIN;
      const F = TTT.floorY, U = F + TTT.story;
      for (const [x, y, z, i] of [[ox, F + 4.6, oz - 2.5, 0.9], [ox, U + 2.2, oz + 7, 0.6]]) {
        const l = new PointLight('tttLamp', new Vector3(x, y, z), s);
        l.diffuse = Color3.FromHexString('#ffc27a');
        l.specular = Color3.Black();
        l.range = 14;
        l.intensity = i;
        lights.push(l);
      }
      const lampMat = new StandardMaterial('tttLampMat', s);
      lampMat.diffuseColor = Color3.FromHexString('#ffd88a');
      lampMat.emissiveColor = Color3.FromHexString('#ffcf7a');
      lampMat.disableLighting = true;
      mats.push(lampMat);
      ctx.arena.objects.forEach((o, i) => { if (o.tag === 'lamp' && ctx.meshes[i]) ctx.meshes[i]!.material = lampMat; });
    },

    state(ctx, s) {
      st = s as TState;
      guns?.state(st);
      if (typeof st.det === 'number' && st.det >= 0) det = st.det;
      if (st.win && !win) win = st.win;
      for (const [id, p] of Object.entries(st.b ?? {})) addBody(ctx, Number(id), p);
    },

    event(ctx, e) {
      if (!guns) return;
      guns.event(ctx, e);
      const ev = e as { k: string; id?: number; v?: number; by?: number; p?: number[]; win?: 'T' | 'I'; roles?: Record<string, TttRole>; r?: TttRole };
      if (ev.k === 'det' && typeof ev.id === 'number') {
        det = ev.id;
      } else if (ev.k === 'k' && ev.v !== undefined && ev.p) {
        addBody(ctx, ev.v, ev.p);
      } else if (ev.k === 'found' && ev.id !== undefined && ev.r && ROLE_NAME[ev.r]) {
        ctx.audio.play('reveal', { gain: 0.6, at: ctx.posOf(ev.by ?? -1) });
      } else if (ev.k === 'end' && ev.win) {
        win = ev.win;
        endRoles = ev.roles ?? null;
      }
    },

    update(ctx, dt) {
      if (!guns) return;
      guns.update(ctx, dt);
      for (const [id, b] of bodies) drawLabel(ctx, id, b, roleOf(id));
    },

    seat(): SeatView {
      const g = guns!.seat();
      let roleShownAt = -1;
      let lastReq = -9;
      let bannerEl: HTMLDivElement | null = null, endEl: HTMLDivElement | null = null, deadEl: HTMLDivElement | null = null;
      let lastBanner = '', lastEnd = '', lastDead = '';
      return {
        mount(sc) {
          g.mount(sc);
          if (!g.root) return;
          const div = (cls: string) => { const d = document.createElement('div'); d.className = cls; return d; };
          bannerEl = div('gh-banner');
          deadEl = div('gh-spectator');
          endEl = div('gh-endpanel');
          g.root.append(bannerEl, deadEl, endEl);
        },

        event(sc, e, priv) {
          g.event(sc, e);
          const ev = e as { k: string; id?: number; r?: TttRole; m?: number[]; by?: number; win?: 'T' | 'I' };
          if (priv && ev.k === 'role' && ev.r && ROLE_NAME[ev.r]) {
            // my secret role: only ever from my own private events
            const first = !roles.has(sc.myId);
            roles.set(sc.myId, { r: ev.r, mates: new Set(ev.m ?? []) });
            if (first) {
              roleShownAt = Math.max(TTT.prep, sc.playTime());
              sc.audio.play(ev.r === 'T' ? 'trapSet' : 'reveal', { gain: 0.9 });
            }
          } else if (ev.k === 'found' && ev.id !== undefined && ev.r && ROLE_NAME[ev.r]) {
            const by = ev.by ?? -1;
            g.addFeed(`${by >= 0 ? g.nameHtml(sc, by) + ' fand ' : 'Gefunden: '}${g.nameHtml(sc, ev.id)} ${roleTag(ev.r)}`, 8, by === sc.myId);
          } else if (ev.k === 'end' && ev.win) {
            const mine = roles.get(sc.myId)?.r === 'T' ? 'T' : 'I';
            sc.audio.play(mine === ev.win ? 'trophy' : 'coinLoss', { gain: 0.8 });
          }
        },

        action(sc, a, slot) { g.action(sc, a, slot); },

        update(sc, dt) {
          const meta = sc.meta();
          const t = sc.playTime();
          const playing = meta.stage === 'play';
          const prep = playing && t < TTT.prep;
          const prepLeft = Math.max(0, Math.ceil(TTT.prep - Math.max(0, t)));
          g.clockOverride = prep ? prepLeft : null;
          g.update(sc, dt);
          const mine = roles.get(sc.myId);
          const myRole = mine?.r ?? null;
          // role lost (reload / joined late)? ask again
          if (playing && !myRole && t > TTT.prep + 0.5 && g.clock - lastReq > 2) { lastReq = g.clock; sc.send({ role: 1 }); }
          if (!bannerEl || !endEl || !deadEl || !g.hud) return;
          const n = meta.participants.length, nT = tttTraitors(n);
          const alive = st?.n ?? n - meta.out.length;
          g.hud.match(
            { label: 'Am Leben', value: alive, color: '#dfe8f5' },
            { label: 'Deine Rolle', value: myRole ? ROLE_NAME[myRole] : '?', color: myRole ? ROLE_COLOR[myRole] : '#9fb0c8', me: !!myRole, word: true },
            prep ? 'Vorbereitung' : 'Restzeit',
            det >= 0 ? `Detektiv: ${g.nameHtml(sc, det, ROLE_COLOR.D)}` : '',
          );
          // banner: prep countdown / role reveal
          let banner = '';
          if (prep && t > 0.9) {
            banner = `<div class="gh-btitle">Verteilt euch!</div>` +
              `<div class="gh-bsub">${nT ? `${nT} Verräter ${nT > 1 ? 'sind' : 'ist'} unter euch.` : 'Niemand ist verdächtig …'}</div>`;
          } else if (playing && myRole && roleShownAt >= 0 && t - roleShownAt < 4) {
            const mateNames = [...mine!.mates].map((id) => `<b style="color:${ROLE_COLOR.T}">${esc(sc.name(id))}</b>`).join(', ');
            banner = `<div class="gh-bkicker">Du bist</div><div class="gh-brole" style="--c:${ROLE_COLOR[myRole]}">${ROLE_NAME[myRole]}</div>` +
              `<div class="gh-bsub">${myRole === 'T' ? `Erledige heimlich alle anderen!${mateNames ? `<br>Mitverräter: ${mateNames}` : ''}`
                : myRole === 'D' ? 'Alle kennen dich. Finde die Verräter!' : 'Überlebe und finde die Verräter!'}</div>`;
          }
          if (banner !== lastBanner) { if (banner) bannerEl.innerHTML = banner; bannerEl.classList.toggle('show', !!banner); lastBanner = banner; }
          // dead
          let dead = '';
          if (playing && meta.out.includes(sc.myId) && !win) {
            dead = `<div class="gh-dtitle">Du bist tot</div>${g.killerId >= 0 ? `<div class="gh-dby">Erwischt von ${g.nameHtml(sc, g.killerId)}</div>` : ''}` +
              '<div class="gh-dtime">Du schaust zu – nichts verraten!</div>';
          }
          if (dead !== lastDead) { if (dead) deadEl.innerHTML = dead; deadEl.classList.toggle('show', !!dead); lastDead = dead; }
          // round end panel
          let end = '';
          if (win) {
            const rows = [...meta.participants].sort((a, b) => (roleOf(a) === 'T' ? 0 : 1) - (roleOf(b) === 'T' ? 0 : 1)).map((id) => {
              const r = roleOf(id) ?? 'I';
              const out = meta.out.includes(id);
              return `<div class="gh-erow${out ? ' out' : ''}"><span>${out ? '✝ ' : ''}${g.nameHtml(sc, id)}</span>${roleTag(r)}</div>`;
            }).join('');
            end = `<div class="gh-etitle" style="color:${win === 'T' ? ROLE_COLOR.T : ROLE_COLOR.I}">${win === 'T' ? 'Die Verräter gewinnen!' : 'Die Unschuldigen gewinnen!'}</div>${rows}`;
          }
          if (end !== lastEnd) { if (end) endEl.innerHTML = end; endEl.classList.toggle('show', !!end); lastEnd = end; }
        },

        dispose(sc) {
          g.dispose(sc);
          bannerEl = endEl = deadEl = null;
        },
      };
    },

    dispose() {
      guns?.dispose();
      guns = null;
      for (const d of dimmed) d.l.intensity = d.i;
      dimmed.length = 0;
      for (const l of lights) l.dispose();
      lights.length = 0;
      for (const b of bodies.values()) b.tex.dispose();
      bodies.clear();
      for (const m of meshes) m.dispose();
      meshes.length = 0;
      for (const m of mats) m.dispose();
      mats.length = 0;
      st = null; roles.clear(); det = -1; win = null; endRoles = null;
    },
  };
}
