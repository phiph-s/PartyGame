/*
 * Button hints that follow the input device: keyboard/mouse keycaps, or controller button icons
 * (Xbox layout: A green, B red, X blue, Y yellow, bumpers, triggers, sticks, D-pad, View/Menu).
 *
 * Every hint is rendered in both variants (`.kb` / `.gp` spans); CSS shows one of them depending
 * on `.padmode` on the seat root (extra split-screen seats) or on <body> (seat 0 playing with a
 * controller). So switching devices is a class toggle, no re-render.
 *
 * renderHint(text) understands
 *  - `{kb text|G1+G2}` explicit pair: keyboard text, controller glyphs (`+` = together, `/` = either)
 *  - `{G}` a glyph shown for both devices (e.g. `{Start}` in a controller-only hint)
 *  - plain keyboard wording (minigame controls lines, HUD lines): WASD, Leertaste, Klick, Maus, ...
 *    is recognized and gets its controller counterpart automatically.
 */

export type Glyph =
  | 'A' | 'B' | 'X' | 'Y' | 'LB' | 'RB' | 'LT' | 'RT' | 'Start' | 'Back'
  | 'LS' | 'RS' | 'LSC' | 'RSC' | 'LSX' | 'LSY' | 'RSX' | 'DPad' | 'DLR' | 'DLeft' | 'DRight' | 'DUp' | 'DDown';

const FACE: Record<string, string> = { A: '#5fc142', B: '#e8473c', X: '#3a8fe6', Y: '#f3c12c' };
const DARK = '#2b2f38', RIM = '#11141a', LIGHT = '#e9edf3';

const svg = (w: number, body: string) =>
  `<svg class="glyph" viewBox="0 0 ${w} 24" width="${w / 24}em" height="1em" aria-hidden="true">${body}</svg>`;
const label = (x: number, y: number, t: string, size: number, fill = LIGHT) =>
  `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif" font-weight="800" font-size="${size}" fill="${fill}">${t}</text>`;

function stick(side: 'L' | 'R', arrows: '' | 'x' | 'y') {
  const a = 'fill="' + LIGHT + '"';
  const arr = arrows === 'y'
    ? `<path d="M12 1.2l2.6 3h-5.2z" ${a}/><path d="M12 22.8l2.6-3h-5.2z" ${a}/>`
    : arrows === 'x'
      ? `<path d="M1.2 12l3-2.6v5.2z" ${a}/><path d="M22.8 12l-3-2.6v5.2z" ${a}/>`
      : '';
  return svg(24, `<circle cx="12" cy="12" r="10.6" fill="${RIM}"/><circle cx="12" cy="12" r="8.2" fill="${DARK}" stroke="#4a505c" stroke-width="1.2"/>${arr}${label(12, 12.6, side + 'S', 8.6)}`);
}

function stickPress(side: 'L' | 'R') {
  return svg(24, `<circle cx="12" cy="12" r="10.6" fill="${RIM}"/><circle cx="12" cy="12" r="8.2" fill="${DARK}" stroke="#4a505c" stroke-width="1.2"/>`
    + `<path d="M12 22.6l3.2-3.6H8.8z" fill="#ffd34d"/>${label(12, 11.8, side + 'S', 8.2)}`);
}

function dpad(hi: ('l' | 'r' | 'u' | 'd')[]) {
  const c = (on: boolean) => (on ? LIGHT : '#59606d');
  const all = hi.length === 0;
  return svg(24, `<path d="M8.5 1.5h7v7h7v7h-7v7h-7v-7h-7v-7h7z" fill="${RIM}"/>`
    + `<rect x="9.6" y="2.6" width="4.8" height="6.4" rx="1" fill="${c(all || hi.includes('u'))}"/>`
    + `<rect x="9.6" y="15" width="4.8" height="6.4" rx="1" fill="${c(all || hi.includes('d'))}"/>`
    + `<rect x="2.6" y="9.6" width="6.4" height="4.8" rx="1" fill="${c(all || hi.includes('l'))}"/>`
    + `<rect x="15" y="9.6" width="6.4" height="4.8" rx="1" fill="${c(all || hi.includes('r'))}"/>`
    + `<rect x="9.6" y="9.6" width="4.8" height="4.8" fill="${DARK}"/>`);
}

const cache = new Map<Glyph, string>();
/** SVG markup of one controller button icon */
export function glyphSvg(g: Glyph): string {
  let s = cache.get(g);
  if (s) return s;
  switch (g) {
    case 'A': case 'B': case 'X': case 'Y':
      s = svg(24, `<circle cx="12" cy="12" r="11" fill="${RIM}"/><circle cx="12" cy="12" r="9.4" fill="${DARK}"/>${label(12, 12.8, g, 12.5, FACE[g])}`);
      break;
    case 'LB': case 'RB':
      s = svg(34, `<rect x="1" y="4" width="32" height="16" rx="${g === 'LB' ? 8 : 3}" ry="${g === 'LB' ? 3 : 8}" fill="${RIM}"/>`
        + `<rect x="2.6" y="5.6" width="28.8" height="12.8" rx="6" fill="${DARK}"/>${label(17, 12.4, g, 10.5)}`);
      break;
    case 'LT': case 'RT':
      s = svg(26, `<path d="M3 22V9.5C3 4.8 7 1.5 13 1.5s10 3.3 10 8V22z" fill="${RIM}"/>`
        + `<path d="M4.8 20.4V9.8c0-3.6 3.3-6.5 8.2-6.5s8.2 2.9 8.2 6.5v10.6z" fill="${DARK}"/>${label(13, 13.4, g, 10.5)}`);
      break;
    case 'Start':
      s = svg(24, `<circle cx="12" cy="12" r="10.6" fill="${RIM}"/><circle cx="12" cy="12" r="9" fill="${DARK}"/>`
        + `<path d="M7.5 8.4h9M7.5 12h9M7.5 15.6h9" stroke="${LIGHT}" stroke-width="1.7" stroke-linecap="round"/>`);
      break;
    case 'Back':
      s = svg(24, `<circle cx="12" cy="12" r="10.6" fill="${RIM}"/><circle cx="12" cy="12" r="9" fill="${DARK}"/>`
        + `<rect x="6.6" y="7" width="7.4" height="6" rx="1" fill="none" stroke="${LIGHT}" stroke-width="1.5"/>`
        + `<rect x="10" y="11" width="7.4" height="6" rx="1" fill="${DARK}" stroke="${LIGHT}" stroke-width="1.5"/>`);
      break;
    case 'LS': s = stick('L', ''); break;
    case 'RS': s = stick('R', ''); break;
    case 'LSC': s = stickPress('L'); break;
    case 'RSC': s = stickPress('R'); break;
    case 'LSX': s = stick('L', 'x'); break;
    case 'LSY': s = stick('L', 'y'); break;
    case 'RSX': s = stick('R', 'x'); break;
    case 'DPad': s = dpad([]); break;
    case 'DLR': s = dpad(['l', 'r']); break;
    case 'DLeft': s = dpad(['l']); break;
    case 'DRight': s = dpad(['r']); break;
    case 'DUp': s = dpad(['u']); break;
    case 'DDown': s = dpad(['d']); break;
  }
  cache.set(g, s!);
  return s!;
}

const GLYPHS = new Set<string>(['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Start', 'Back', 'LS', 'RS', 'LSX', 'LSY', 'RSX', 'DPad', 'DLR', 'DLeft', 'DRight', 'DUp', 'DDown']);

/** keyboard wording -> controller glyphs (longest first; whole words only) */
const AUTO: [RegExp, string][] = ([
  ['Linksklick', 'RT'], ['Rechtsklick', 'LT'], ['Klicken', 'RT'], ['Klick', 'RT'],
  ['Leertaste', 'A'], ['WASD', 'LS'], ['W/S', 'LSY'], ['A/D', 'LSX'],
  ['Mausrad', 'B'], ['Maus', 'RS'], ['1/2/3', 'DPad'], ['1/2', 'DLeft/DUp'], ['1 – 4', 'DPad'], ['Enter', 'Start'],
] as [string, string][]).map(([k, g]) => [new RegExp(`(?<![\\wäöüÄÖÜ])${k.replace(/[/]/g, '\\/')}(?![\\wäöüÄÖÜ])`), g]);

function glyphGroup(spec: string): HTMLElement {
  const g = document.createElement('span');
  g.className = 'glyphs';
  let html = '';
  for (const part of spec.split(/([+/])/)) {
    if (part === '+') html += '<i class="gsep">+</i>';
    else if (part === '/') html += '<i class="gsep">/</i>';
    else if (GLYPHS.has(part)) html += glyphSvg(part as Glyph);
  }
  g.innerHTML = html;
  return g;
}

function pair(kb: string, gp: string): HTMLElement {
  const w = document.createElement('span');
  w.className = 'ctl';
  const k = document.createElement('kbd');
  k.className = gp ? 'kb' : 'kb only'; // no controller equivalent: keycap for both devices
  k.textContent = kb;
  if (!gp) { w.append(k); return w; }
  const p = glyphGroup(gp);
  p.classList.add('gp');
  w.append(k, p);
  return w;
}

function autoInto(out: DocumentFragment, text: string) {
  while (text) {
    let best: { i: number; len: number; g: string; s: string } | null = null;
    for (const [re, g] of AUTO) {
      const m = re.exec(text);
      if (m && (!best || m.index < best.i || (m.index === best.i && m[0].length > best.len))) best = { i: m.index, len: m[0].length, g, s: m[0] };
    }
    if (!best) { out.append(text); return; }
    if (best.i > 0) out.append(text.slice(0, best.i));
    out.append(pair(best.s, best.g));
    text = text.slice(best.i + best.len);
  }
}

/** hint text -> DOM with keycaps / controller icons (see the header comment for the markup) */
export function renderHint(text: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const re = /\{([^{}]*)\}/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    autoInto(out, text.slice(last, m.index));
    const body = m[1], bar = body.indexOf('|');
    if (bar >= 0) out.append(pair(body.slice(0, bar), body.slice(bar + 1)));
    else out.append(glyphGroup(body));
    last = m.index + m[0].length;
  }
  autoInto(out, text.slice(last));
  return out;
}

/** element with a rendered hint */
export function hintEl(tag: string, cls: string, text: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(renderHint(text));
  return e;
}

/** set an element's content to a rendered hint (skips the work when the text didn't change) */
export function setHint(e: HTMLElement, text: string) {
  if (e.dataset.hint === text) return;
  e.dataset.hint = text;
  e.replaceChildren(renderHint(text));
}

/** both bindings side by side (settings menu): action | keyboard/mouse | controller */
const BINDINGS: [string, string, string][] = [
  ['Laufen / Fahren', 'WASD', 'LS'],
  ['Umschauen / Zielen', 'Maus', 'RS'],
  ['Sprinten', '2× W', 'LSC'],
  ['Sneaken', 'Shift', 'RSC'],
  ['Springen / Driften', 'Leertaste', 'A'],
  ['Aktion / Item', 'Linksklick / E', 'RT/RB/X'],
  ['Schießen (Shooter)', 'Linksklick', 'RT/RB'],
  ['Nachladen (Shooter)', 'R', 'X'],
  ['Zweitaktion / Zielfernrohr', 'Rechtsklick', 'LT/LB'],
  ['Abbrechen / Weglegen', 'Q', 'B'],
  ['Geschütz bedienen / verlassen', 'E', 'X'],
  ['Item / Waffe wählen', '1 – 4', 'DPad'],
  ['Waffe wechseln', 'Mausrad', 'B'],
  ['Aussehen ändern (Lobby)', 'C', 'X'],
  ['Spiel starten (Host)', 'Enter', 'Start'],
  ['Rundenzahl (Host)', 'R', 'Y'],
  ['Zuschauerbild', 'V', 'Back'],
  ['Splitscreen beitreten', '–', 'Start'],
  ['Splitscreen verlassen', '–', 'Back+Start'],
];
export function fillControlsTable(root: HTMLElement | null) {
  if (!root) return;
  const cell = (cls: string, text: string) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
  root.replaceChildren(cell('h', 'Aktion'), cell('h', 'Tastatur'), cell('h', 'Controller'));
  for (const [what, kb, gp] of BINDINGS) {
    const k = document.createElement('kbd');
    k.className = 'kb'; k.textContent = kb;
    if (kb === '–') k.style.opacity = '.4';
    root.append(cell('', what), k, glyphGroup(gp));
  }
}

/** a hint part shown only in controller mode (e.g. " · {A} bestätigen") */
export function padOnly(text: string): HTMLElement {
  const w = document.createElement('span');
  w.className = 'ctl';
  const g = document.createElement('span');
  g.className = 'gp';
  g.append(renderHint(text));
  w.append(g);
  return w;
}
