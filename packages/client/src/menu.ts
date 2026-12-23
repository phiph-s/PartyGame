import { QUALITY_LABEL, quality } from './gfx/quality.ts';
import { fillControlsTable } from './glyphs.ts';
import { rumblePad } from './input.ts';
import { listRooms, type RoomSummary } from './net.ts';
import { prefs, savePrefs, effectsVolume } from './prefs.ts';
import type { Audio } from './audio.ts';

/*
 * Main menu: name, lobby browser (join / create), settings.
 * DOM on top of the 3D scene; the scene behind it shows a slowly orbited arena.
 */

const $ = (id: string) => document.getElementById(id)!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const ROOM_IDEAS = ['Kokos-Bucht', 'Lava-Lounge', 'Möwen-Nest', 'Palmen-Club', 'Sandburg', 'Wellenreiter', 'Leuchtturm', 'Schatzinsel', 'Muschel-Bar', 'Riff-Runde'];
const PHASE: Record<string, string> = { lobby: 'Wartet', board: 'Im Spiel', minigame: 'Minigame', end: 'Siegerehrung' };

export class Menu {
  private root = $('menu');
  private list = $('menu-rooms');
  private nameIn = $('menu-name') as HTMLInputElement;
  private roomIn = $('menu-room') as HTMLInputElement;
  private msg = $('menu-msg');
  private timer = 0;
  private audio: Audio;
  onJoin: (room: string, name: string) => void = () => {};

  constructor(audio: Audio, engineName: string) {
    this.audio = audio;
    this.nameIn.value = prefs.name;
    this.roomIn.placeholder = ROOM_IDEAS[Math.floor(Math.random() * ROOM_IDEAS.length)];
    this.nameIn.addEventListener('change', () => this.saveName());
    $('menu-create').addEventListener('click', () => this.join(this.roomIn.value.trim() || this.roomIn.placeholder));
    this.roomIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.join(this.roomIn.value.trim() || this.roomIn.placeholder); });
    $('menu-refresh').addEventListener('click', () => { void this.refresh(); this.audio.play('click'); });

    // settings
    const sens = $('set-sens') as HTMLInputElement, sensVal = $('set-sens-val');
    const vol = $('set-vol') as HTMLInputElement, volVal = $('set-vol-val');
    const inv = $('set-invert') as HTMLInputElement;
    const rum = $('set-rumble') as HTMLInputElement;
    const toSlider = (rad: number) => Math.round(rad * 10000); // 0.003 -> 30
    sens.value = String(toSlider(prefs.mouseSens));
    vol.value = String(Math.round(prefs.volume * 100));
    inv.checked = prefs.invertY;
    rum.checked = prefs.rumble;
    const show = () => { sensVal.textContent = (Number(sens.value) / 10).toFixed(1); volVal.textContent = `${vol.value}%`; };
    show();
    sens.addEventListener('input', () => { prefs.mouseSens = Number(sens.value) / 10000; show(); savePrefs(); });
    vol.addEventListener('input', () => { prefs.volume = Number(vol.value) / 100; this.audio.setVolume(effectsVolume()); show(); savePrefs(); });
    vol.addEventListener('change', () => this.audio.play('coin'));
    inv.addEventListener('change', () => { prefs.invertY = inv.checked; savePrefs(); });
    fillControlsTable(document.getElementById('controls-table'));
    rum.addEventListener('change', () => { prefs.rumble = rum.checked; savePrefs(); if (rum.checked) for (const p of navigator.getGamepads?.() ?? []) rumblePad(p, 0.6, 0.4, 180); });
    // graphics backend + quality (need a reload)
    const gfx = $('set-gfx') as HTMLSelectElement;
    gfx.value = prefs.graphics;
    $('set-gfx-now').textContent = engineName;
    gfx.addEventListener('change', () => {
      prefs.graphics = gfx.value as typeof prefs.graphics;
      savePrefs();
      $('set-gfx-hint').hidden = false;
    });
    const detail = $('set-quality') as HTMLSelectElement;
    detail.value = prefs.quality;
    $('set-quality-now').textContent = QUALITY_LABEL[quality];
    detail.addEventListener('change', () => {
      prefs.quality = detail.value as typeof prefs.quality;
      savePrefs();
      $('set-gfx-hint').hidden = false;
    });
    $('set-gfx-reload').addEventListener('click', () => location.reload());
    this.audio.setVolume(effectsVolume());
  }

  get visible() { return !this.root.hidden; }

  show(message = '') {
    this.root.hidden = false;
    this.msg.textContent = message;
    this.msg.hidden = !message;
    void this.refresh();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => void this.refresh(), 3000);
  }

  hide() {
    this.root.hidden = true;
    clearInterval(this.timer);
  }

  private saveName() {
    const n = this.nameIn.value.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16);
    if (n) { prefs.name = n; savePrefs(); }
    this.nameIn.value = prefs.name;
  }

  private join(room: string) {
    const clean = room.replace(/[^\p{L}\p{N} _'-]/gu, '').trim().slice(0, 24);
    if (!clean) return;
    this.saveName();
    this.audio.play('select');
    this.onJoin(clean, prefs.name);
  }

  private async refresh() {
    let rooms: RoomSummary[];
    try { rooms = await listRooms(); } catch {
      this.list.replaceChildren(el('div', 'empty', 'Server nicht erreichbar …'));
      return;
    }
    if (!this.visible) return;
    if (!rooms.length) {
      this.list.replaceChildren(el('div', 'empty', 'Noch keine Lobby offen – erstelle die erste!'));
      return;
    }
    this.list.replaceChildren(...rooms.map((r) => {
      const card = el('button', 'room' + (r.phase === 'lobby' ? '' : ' running'));
      const full = r.players >= r.max;
      card.disabled = full;
      const left = el('div', 'info');
      left.append(el('div', 'rname', r.name), el('div', 'rmeta', [r.host ? `Host: ${r.host}` : '', r.map ? `🗺️ ${r.map}` : ''].filter(Boolean).join(' · ')));
      const right = el('div', 'side');
      right.append(
        el('div', 'count', `${r.players}/${r.max}`),
        el('div', 'phase', r.phase === 'lobby' ? PHASE.lobby : `${PHASE[r.phase] ?? r.phase}${r.round ? ` · ${r.round}/${r.rounds}` : ''}`),
      );
      card.append(left, right);
      card.addEventListener('click', () => this.join(r.name));
      return card;
    }));
  }
}
