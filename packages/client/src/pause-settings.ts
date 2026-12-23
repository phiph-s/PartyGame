import { hintEl } from './glyphs.ts';
import type { Hud } from './hud.ts';
import type { Audio } from './audio.ts';
import type { Edges, Input } from './input.ts';
import { effectsVolume, MUSIC_MIN, prefs, savePrefs } from './prefs.ts';
import type { Radio } from './radio.ts';

/*
 * Mouse sensitivity, overall and music volume inside the pause overlay (mouse, or controller: Start opens it,
 * D-pad picks and changes, B closes). The sensitivity slider drives the main menu's one, so both
 * stay in step; the two volume rows are added to the main menu from here too.
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function slider(label: string, id: string, min: number, max: number) {
  const row = document.createElement('label');
  row.className = 'slider';
  const name = document.createElement('span');
  name.textContent = label;
  const input = document.createElement('input');
  input.type = 'range';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  const value = document.createElement('b');
  row.append(name, input, value);
  return { row, input, value };
}

export class PauseSettings {
  private root = document.createElement('div');
  private sens = slider('Maus-Empfindlichkeit', 'pause-sens', 5, 80);
  private master = slider('Gesamtlautstärke', 'pause-master', 0, 100);
  private menuMaster = slider('Gesamtlautstärke', 'set-master', 0, 100);
  private music = slider('Musik', 'pause-music', MUSIC_MIN * 100, 100);
  private menuMusic = slider('Musik', 'set-music', MUSIC_MIN * 100, 100);
  private nowLine = document.createElement('p');
  private nowKey = '';
  private selected = 0;
  private padMode = false;
  private shown = false;
  private hud: Hud;
  private kbm: Input;
  private radio: Radio;

  private audio: Audio;

  constructor(hud: Hud, kbm: Input, radio: Radio, audio: Audio) {
    this.hud = hud;
    this.kbm = kbm;
    this.radio = radio;
    this.audio = audio;
    const overlay = $('overlay');
    this.root.id = 'pause-settings';
    this.nowLine.className = 'now';
    const padHint = hintEl('p', 'padhint', '{DPad} wählen und ändern · {B} weiter');
    this.root.append(this.sens.row, this.master.row, this.music.row, this.nowLine, padHint);
    $('overlay-leave').before(this.root);
    $('set-vol').closest('label')!.before(this.menuMaster.row);
    $('set-vol').closest('label')!.after(this.menuMusic.row);

    this.sens.input.addEventListener('input', () => this.setSens(Number(this.sens.input.value)));
    for (const m of [this.master, this.menuMaster]) m.input.addEventListener('input', () => this.setMaster(Number(m.input.value)));
    for (const m of [this.music, this.menuMusic]) m.input.addEventListener('input', () => this.setMusic(Number(m.input.value)));

    // using the sliders must not count as "click to keep playing" (also when a drag ends outside)
    let inside = false;
    window.addEventListener('pointerdown', (e) => { inside = this.root.contains(e.target as Node); }, true);
    overlay.addEventListener('click', (e) => {
      if (inside || this.root.contains(e.target as Node)) e.stopImmediatePropagation();
      inside = false;
    }, true);
    // a focused slider would keep eating the arrow keys once the game continues
    document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) (document.activeElement as HTMLElement | null)?.blur(); });
    this.refresh();
    this.radio.applyVolume();
  }

  private setSens(v: number) {
    const menu = $<HTMLInputElement>('set-sens');
    menu.value = String(v);
    menu.dispatchEvent(new Event('input')); // the menu's handler stores it
    this.refresh();
  }

  private setMaster(v: number) {
    prefs.master = Math.min(1, Math.max(0, v / 100));
    savePrefs();
    this.audio.setVolume(effectsVolume());
    this.radio.applyVolume();
    this.refresh();
  }

  private setMusic(v: number) {
    prefs.music = Math.min(1, Math.max(MUSIC_MIN, v / 100));
    savePrefs();
    this.radio.applyVolume();
    this.refresh();
  }

  private refresh() {
    const sens = Math.round(prefs.mouseSens * 10000), music = Math.round(prefs.music * 100);
    this.sens.input.value = String(sens);
    this.sens.value.textContent = (sens / 10).toFixed(1);
    for (const m of [this.music, this.menuMusic]) { m.input.value = String(music); m.value.textContent = `${music}%`; }
    const master = Math.round(prefs.master * 100);
    for (const m of [this.master, this.menuMaster]) { m.input.value = String(master); m.value.textContent = `${master}%`; }
  }

  private highlight() {
    this.root.classList.toggle('pad', this.padMode);
    this.sens.row.classList.toggle('sel', this.selected === 0);
    this.master.row.classList.toggle('sel', this.selected === 1);
    this.music.row.classList.toggle('sel', this.selected === 2);
  }

  /**
   * Once per frame for seat 0, after the overlay reacted to A / Start (`wasPaused` = it was up
   * before that). Returns true if the controller input belongs to the pause screen.
   * `canOpen`: Start has no job in the game right now.
   */
  handlePad(e: Edges, wasPaused: boolean, canOpen: boolean): boolean {
    this.update();
    if (!wasPaused) {
      // Start on a pad nobody plays with yet joins as another player instead
      if (!canOpen || this.hud.overlayVisible || !this.kbm.padMenuPressed()) return false;
      this.padMode = true;
      this.selected = 0;
      this.hud.showOverlay('Pausiert', '{A|A} weiterspielen', true);
      if (document.pointerLockElement) document.exitPointerLock();
      this.highlight();
      return true;
    }
    if (!this.hud.overlayVisible) return true; // closed by A / Start: don't also act in the game
    if (e.slotPad && (e.slot === 1 || e.slot === 3)) { this.padMode = true; this.selected = Math.min(2, Math.max(0, this.selected + (e.slot === 1 ? -1 : 1))); }
    if (e.slotPad && e.nav) {
      this.padMode = true;
      if (this.selected === 0) this.setSens(Math.min(80, Math.max(5, Math.round(prefs.mouseSens * 10000) + e.nav * 2)));
      else if (this.selected === 1) this.setMaster(Math.round(prefs.master * 100) + e.nav * 5);
      else this.setMusic(Math.round(prefs.music * 100) + e.nav * 5);
    }
    if (e.cancel && this.kbm.padActive) this.hud.hideOverlay();
    this.highlight();
    return true;
  }

  private update() {
    const shown = this.hud.overlayVisible;
    if (shown && !this.shown) this.refresh();
    if (!shown) this.padMode = false;
    this.shown = shown;
    const s = this.radio.station;
    const key = s?.id ?? '';
    if (key === this.nowKey) return;
    this.nowKey = key;
    this.nowLine.replaceChildren();
    if (!s) return;
    const link = document.createElement(s.home ? 'a' : 'span');
    link.textContent = s.name;
    if (s.home) Object.assign(link, { href: s.home, target: '_blank', rel: 'noopener noreferrer' });
    this.nowLine.append('📻 ', link, ` · ${s.genre}`);
  }
}
