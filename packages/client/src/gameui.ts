import { RULES, TIMEOUTS, type GameEvent, type GameView } from '@party/shared/game.ts';
import { MAX_PLAYERS } from '@party/shared/constants.ts';
import { ITEMS, ITEM_RULES, type ItemId } from '@party/shared/items.ts';
import { getMinigame } from '@party/shared/minigames/index.ts';
import { getMap } from '@party/shared/maps/index.ts';
import type { PlayerInfo } from '@party/shared/protocol.ts';
import { hintEl, padOnly, renderHint } from './glyphs.ts';
import { setHudVisible } from './hud-transitions.ts';

const SLOT_PAD = ['DLeft', 'DUp', 'DRight', 'DDown'];
const slotKey = (i: number) => hintEl('span', 'key', `{${i + 1}|${SLOT_PAD[i] ?? 'DPad'}}`);

/*
 * DOM HUD for the board game. Purely a view of (GameView + roster + events);
 * all decisions happen on the server.
 */

const el = (tag: string, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** write text into an element; a changed value gets a short bump */
function setValue(e: Element, text: string) {
  if (e.textContent === text) return;
  const had = !!e.textContent;
  e.textContent = text;
  if (!had) return;
  e.classList.remove('bump');
  void (e as HTMLElement).offsetWidth;
  e.classList.add('bump');
}

/** player card at the top of the board screen (kept alive, so its values animate) */
function playerCard(): HTMLElement {
  const c = el('div', 'card');
  c.innerHTML = '<div class="name"><span class="pos"></span><span class="n"></span><span class="tag"></span></div>' +
    '<div class="stats"><span>🏆 <b class="trophies"></b></span><span>🪙 <b class="coins"></b></span><span class="shield">🛡️</span></div>' +
    `<div class="bag">${'<i></i>'.repeat(ITEM_RULES.maxItems)}</div>` +
    '<div class="life"><div class="hp"><div class="fill"></div></div><b></b></div>';
  return c;
}

const USE_VERB: Partial<Record<ItemId, string>> = {
  trap: 'Falle legen', grenade: 'Werfen', meteor: 'Meteore rufen', boomerang: 'Werfen', swapper: 'Tauschen', thief: 'Klauen',
  medkit: 'Heilen', turbo: 'Anziehen', roam: 'Losziehen', radio: 'Einschalten', mgChoice: 'Einsetzen', rocket: 'Zünden', tornado: 'Tornado!', shield: 'Aktivieren', trophyWarp: 'Teleportieren',
};
/** why an item did nothing (it stays in the inventory) */
const FIZZLE: Partial<Record<ItemId, string>> = {
  medkit: 'Du hast schon volles Leben', swapper: 'Kein Ziel (oder gleiches Feld) – Item behalten', thief: 'Nichts zu klauen – Item behalten',
  trophyWarp: 'Du stehst schon vor der Trophäe', roam: 'Du bist schon unterwegs', mgChoice: 'Das nächste Minigame wird schon gewählt', rocket: 'Du stehst schon auf der Trophäe', shield: 'Schild ist schon aktiv', tornado: 'Kein anderes Trophäenfeld',
};

export class GameUI {
  private cards: HTMLElement;
  private round: HTMLElement;
  private prompt: HTMLElement;
  private toasts: HTMLElement;
  private big: HTMLElement;
  private panel: HTMLElement;
  private decision: HTMLElement;
  private decisionBar: HTMLElement | null = null;
  private lastDecisionKey = '';
  private view: GameView | null = null;
  private receivedAt = 0;
  private roster = new Map<number, PlayerInfo>();
  private myId = -1;
  private bigTimer = 0;
  private lastCardsKey = '';
  private cardEls = new Map<number, HTMLElement>();
  private introTotal = 1;
  private introBar = el('div', 'fill');
  private lastPanelKey = '';
  private inventory: HTMLElement;
  private lastInvKey = '';
  /** client-side UI state from main: armed item slot, shop cursor, aim feedback */
  armed = -1;
  shopSel = 0;
  /** controller cursor in the minigame vote (shown only in controller mode) */
  voteSel = 0;
  aimInfo = '';
  /** the running minigame's hotbar (weapons), shown in the item slots */
  mgHotbar: { slots: { icon: string; name: string }[]; active: number } | null = null;
  /** extra line from the running minigame's view */
  mgHud = '';
  /** moves from my tile to the trophy (0 = unknown / there) */
  trophySteps = 0;
  /** we are an invisible flying spectator */
  spectating = false;
  private specEl: HTMLElement;
  private mgTop: HTMLElement;
  private mgCard: HTMLElement;
  private voteEl: HTMLElement;
  private mgVoteEl: HTMLElement;
  private lastMgVoteKey = '';
  private mgVoteBar: HTMLElement | null = null;
  private mgVoteTotal = 0;
  /** minigame vote: option index that won (shown until the vote card closes) */
  private mgVoteWon = -1;
  private lastMgKey = '';
  /** countdown elements stay alive so their animations don't restart every second */
  private mgTimer = el('div', 'timer');
  private mgCount = el('div', 'count');
  private lastStage = '';
  private lastVoteKey = '';
  /** end phase: show the results panel only after the ceremony reveal */
  ceremonyResults = true;
  /** split-screen hint lines under the lobby panel (main decides) */
  lobbyHint = '';
  /** extra lobby control under the player list (character editor button) */
  lobbyExtra: Node | null = null;

  /** `root`: this player's HUD container (one per split-screen seat; ids are looked up inside it) */
  constructor(root: HTMLElement) {
    const q = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;
    this.cards = q('cards');
    this.round = q('round');
    this.prompt = q('prompt');
    this.toasts = q('toasts');
    this.big = q('big');
    this.panel = q('panel');
    this.decision = q('decision');
    this.inventory = q('inventory');
    this.specEl = q('spectate');
    this.mgTop = q('mgtop');
    this.mgCard = q('mgcard');
    this.voteEl = q('vote');
    this.mgVoteEl = q('mgvote');
  }

  /** Forget the room (leaving). */
  reset() {
    this.view = null;
    this.roster = new Map();
    this.myId = -1;
    this.lastCardsKey = this.lastPanelKey = this.lastDecisionKey = this.lastMgKey = this.lastVoteKey = this.lastInvKey = this.lastMgVoteKey = '';
    for (const e of [this.cards, this.prompt, this.panel, this.decision, this.inventory, this.mgTop, this.mgCard, this.voteEl, this.mgVoteEl, this.specEl]) setHudVisible(e, false, true);
    this.cards.replaceChildren();
    this.cardEls.clear();
    this.round.textContent = '';
    this.toasts.replaceChildren();
    this.big.className = '';
  }

  /** Ceremony: a place is revealed. */
  revealPlace(place: number, id: number) {
    const v = this.view;
    const p = v?.players.find((x) => x.id === id);
    if (place === 0) this.bigText(`🏆 ${this.name(id)} gewinnt!`, this.color(id), 'trophy', 4200);
    else this.bigText(`${place + 1}. ${this.name(id)}`, this.color(id), 'banner', 1300);
    if (p && place === 0) this.toast(`${p.trophies} 🏆 · ${p.coins} 🪙`, this.color(id));
  }

  name(id: number) { return this.roster.get(id)?.name ?? `#${id}`; }
  color(id: number) { return this.roster.get(id)?.color ?? '#fff'; }

  setRoster(players: PlayerInfo[], myId: number) {
    this.roster = new Map(players.map((p) => [p.id, p]));
    this.myId = myId;
    this.lastCardsKey = this.lastPanelKey = this.lastMgKey = '';
  }

  setView(v: GameView) {
    this.view = v;
    this.receivedAt = performance.now();
    const stage = v.mg?.stage ?? '';
    if (stage === 'play' && this.lastStage === 'intro') this.bigText('LOS!', '#ffd34d', 'banner', 900);
    this.lastStage = stage;
  }

  /** ms left of the minigame stage, counting down locally between updates */
  private mgLeft(): number {
    const m = this.view?.mg;
    return m ? Math.max(0, m.timeLeftMs - (performance.now() - this.receivedAt)) : 0;
  }

  private timeLeft(): number {
    if (!this.view?.timeLeftMs) return 0;
    return Math.max(0, Math.ceil((this.view.timeLeftMs - (performance.now() - this.receivedAt)) / 1000));
  }

  onEvents(evs: GameEvent[]) {
    for (const e of evs) {
      switch (e.k) {
        case 'roll': break; // revealed when the physical die settles (see reveal())
        case 'item': {
          const verb = e.from === 'shop' ? 'kauft' : e.from === 'minigame' ? 'gewinnt' : e.from === 'special' ? 'erhält das Spezial-Item' : 'findet';
          this.toast(`${this.name(e.id)} ${verb} ${ITEMS[e.item].icon} ${ITEMS[e.item].name}`, this.color(e.id));
          break;
        }
        case 'itemLost': this.toast(`${this.name(e.id)}: Inventar voll – ${ITEMS[e.item].name} verfällt`, this.color(e.id)); break;
        case 'itemUse': if (e.id !== this.myId) this.toast(`${this.name(e.id)} benutzt ${ITEMS[e.item].icon} ${ITEMS[e.item].name}`, this.color(e.id)); break;
        case 'blast': break; // damage shows as hp toasts
        case 'throw': case 'meteor': case 'boomerang': break; // visuals only
        case 'warp': this.bigText(`🌀 ${this.name(e.id)} springt vor die Trophäe!`, this.color(e.id)); break;
        case 'swap': this.bigText(`🔄 ${this.name(e.a)} ⇄ ${this.name(e.b)}`, this.color(e.a)); break;
        case 'itemSteal':
          this.bigText(`🧤 ${this.name(e.to)} klaut ${e.to === this.myId || e.from === this.myId ? `${ITEMS[e.item].icon} ${ITEMS[e.item].name}` : 'ein Item'} von ${this.name(e.from)}`, this.color(e.to));
          break;
        case 'tornado': this.bigText('🌪️ Ein Tornado weht die Trophäe weg!', '#d9e2ea'); break;
        case 'shield':
          if (e.on) this.toast(`🛡️ ${this.name(e.id)} ist geschützt`, this.color(e.id));
          else this.toast(`${this.name(e.id)}: Schutzschild erlischt`, this.color(e.id));
          break;
        case 'blocked': this.toast(`🛡️ Schild von ${this.name(e.id)} hält!`, this.color(e.id)); break;
        case 'fizzle':
          if (e.id === this.myId) this.toast(`${ITEMS[e.item].icon} ${FIZZLE[e.item] ?? 'Hätte keine Wirkung'}`, '#ff8a8d');
          break;
        case 'steal': this.bigText(`${ITEMS[e.item ?? 'magnet'].icon} ${this.name(e.to)} klaut ${e.amount} 🪙`, this.color(e.to)); break;
        case 'trapSet': this.toast(`${this.name(e.owner)} legt eine Falle`, this.color(e.owner)); break;
        case 'trapHit': this.bigText(`🪤 ${this.name(e.id)} tappt in die Falle!`, this.color(e.owner)); break;
        case 'kill': this.bigText(`💀 ${this.name(e.by)} erledigt ${this.name(e.id)}`, this.color(e.by)); break;
        case 'coins': this.toast(`${this.name(e.id)} ${e.delta > 0 ? '+' : ''}${e.delta} 🪙`, this.color(e.id)); break;
        case 'hp': this.toast(`${this.name(e.id)} ${e.delta > 0 ? '+' : ''}${e.delta} ❤`, this.color(e.id)); break;
        case 'trophy':
          this.bigText(e.id === this.myId ? '🏆 Trophäe gekauft!' : `🏆 ${this.name(e.id)} holt eine Trophäe!`, this.color(e.id), 'trophy', 3400);
          break;
        case 'death': if (e.id !== this.myId) this.bigText(`💀 ${this.name(e.id)} → Friedhof`, this.color(e.id)); break;
        case 'trophyMoved': this.toast('Die Trophäe ist weitergezogen …', '#ffc531'); break;
        case 'turn':
          if (e.id === this.myId) this.bigText('Du bist dran!', this.color(e.id), 'banner');
          else this.toast(`${this.name(e.id)} ist dran`, this.color(e.id));
          break;
        case 'round': this.bigText(`Runde ${e.round}`, '#ffffff'); break;
        case 'minigame': break; // shown on the results card
        case 'mgChosen': this.mgVoteWon = e.index; this.lastMgVoteKey = ''; break;
        case 'mapFx': this.mapFx(e); break;
        case 'aborted': this.bigText(e.what === 'minigame' ? '⛔ Minigame abgebrochen' : '⛔ Zug abgebrochen', '#ff8a8d', 'banner', 1800); break;
      }
    }
  }

  private mapFx(e: Extract<GameEvent, { k: 'mapFx' }>) {
    const gate = e.gate === 'zugbruecke' ? 'Zugbrücke' : e.gate === 'steg' ? 'Wackelsteg' : 'Weg';
    switch (e.fx) {
      case 'gateClosed':
        this.bigText(e.gate === 'steg' ? '💥 Der Wackelsteg ist eingestürzt!' : `⛓️ Die ${gate} ist hochgezogen!`, '#ffb070', 'banner', 2200);
        break;
      case 'gateOpen':
        this.bigText(e.gate === 'steg' ? '🔨 Der Wackelsteg ist repariert' : `⛓️ Die ${gate} ist wieder unten`, '#9be27a', 'banner', 2000);
        break;
      case 'wind': this.bigText('🌬️ Windböe! Alle fliegen ein Feld weiter', '#bfe6ff', 'banner', 2200); break;
      case 'cannon': if (e.id !== undefined) this.toast(`💣 ${this.name(e.id)} wird aus der Kanone geschossen!`, this.color(e.id)); break;
    }
  }

  /** short toast in your own color */
  toastSelf(text: string) { this.toast(text, this.color(this.myId)); }

  private toast(text: string, color: string) {
    const t = el('div', 'toast', text);
    t.style.setProperty('--c', color);
    this.toasts.prepend(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
    while (this.toasts.children.length > 5) this.toasts.lastElementChild!.remove();
  }

  /** Dice result, shown when the dice come to rest. */
  reveal(values: number[], id: number) {
    const bonus = this.view && this.view.activeId === id ? this.view.bonusMoves ?? 0 : 0;
    const sum = values.reduce((a, b) => a + b, 0) + bonus;
    const parts = [...values.map(String), ...(bonus ? [`${bonus} 👟`] : [])];
    this.bigText(parts.length > 1 ? `${parts.join(' + ')} = ${sum}` : `${sum}`, this.color(id), 'dice');
  }

  private bigText(text: string, color: string, kind = '', ms = 1400) {
    this.big.textContent = text;
    this.big.style.setProperty('--c', color);
    this.big.className = 'show ' + kind;
    clearTimeout(this.bigTimer);
    this.bigTimer = window.setTimeout(() => { this.big.className = ''; }, ms);
  }

  /** Per frame (cheap: DOM only touched when something changed). */
  update() {
    const v = this.view;
    if (!v) return;
    const me = this.myId;
    const active = v.activeId === me;

    this.updateMinigame(v);
    this.updateVote(v);
    this.updateMgVote(v);
    setHudVisible(this.specEl, this.spectating);

    // player cards (during a minigame the minigame scoreboard takes their place)
    const cardsKey = JSON.stringify([v.players, v.activeId, v.phase, v.order, [...this.roster.values()].map((r) => r.connected)]);
    if (v.phase === 'minigame') { setHudVisible(this.cards, false); this.lastCardsKey = ''; }
    else if (cardsKey !== this.lastCardsKey) {
      setHudVisible(this.cards, true);
      this.lastCardsKey = cardsKey;
      this.renderCards(v);
    }
    const roundText = v.phase === 'board' || v.phase === 'minigame' ? `Runde ${v.round} / ${v.rounds}` : '';
    const trophyText = v.phase === 'board' && this.trophySteps > 0 ? ` · 🏆 in ${this.trophySteps} ${this.trophySteps === 1 ? 'Feld' : 'Feldern'}` : '';
    if (this.round.textContent !== roundText + trophyText) this.round.textContent = roundText + trophyText;

    // my decisions: big card with key badges + timer bar; everything else: small status line
    const t = this.timeLeft();
    const myItems = v.players.find((p) => p.id === me)?.items ?? [];
    let decisionKey = active && v.phase === 'board' && (v.step === 'roll' || v.step === 'choosePath' || v.step === 'shop' || v.step === 'itemShop') ? v.step : '';
    if (decisionKey === 'roll') {
      const armedItem = myItems[this.armed];
      decisionKey = armedItem ? `aim:${armedItem}:${v.roaming}` : v.roaming ? `roam:${myItems.length > 0}` : `roll:${myItems.length > 0 && !v.itemUsed}`;
    }
    if (decisionKey === 'itemShop') decisionKey = `itemShop:${v.shopOffers.join(',')}:${this.shopSel}`;
    this.updateInventory(v, myItems, active && v.step === 'roll' && !v.itemUsed);
    if (decisionKey !== this.lastDecisionKey) {
      this.lastDecisionKey = decisionKey;
      this.renderDecision(decisionKey, v);
    }
    const info = this.decision.querySelector('.aiminfo');
    if (info && info.textContent !== this.aimInfo) info.textContent = this.aimInfo;
    if (this.decisionBar && v.timeLeftMs) {
      const total = (v.step === 'roll' && v.roaming ? ITEM_RULES.roam.seconds : TIMEOUTS[v.step as 'roll' | 'choosePath' | 'shop' | 'itemShop']) * 1000;
      const left = Math.max(0, v.timeLeftMs - (performance.now() - this.receivedAt));
      this.decisionBar.style.transform = `scaleX(${Math.min(1, left / total)})`;
      this.decisionBar.classList.toggle('urgent', left < 4000);
    }

    let prompt = '';
    if (v.phase === 'board' && !decisionKey) {
      const who = this.name(v.activeId);
      const timer = t ? ` · ${t}s` : '';
      switch (v.step) {
        case 'roll': prompt = `${who} würfelt …${timer}`; break;
        case 'rolling': prompt = active ? '' : `${who} würfelt …`; break;
        case 'moving': prompt = active ? `Noch ${v.movesLeft} Felder` : `${who} zieht … (${v.movesLeft})`; break;
        case 'choosePath': prompt = `${who} wählt einen Weg …${timer}`; break;
        case 'shop': prompt = `${who} überlegt, eine Trophäe zu kaufen …${timer}`; break;
        case 'itemShop': prompt = `${who} stöbert im Item-Shop …${timer}`; break;
      }
    }
    if (this.prompt.textContent !== prompt) {
      this.prompt.textContent = prompt;
      setHudVisible(this.prompt, !!prompt);
    }

    // center panels: lobby / minigame placeholder / end
    let panelKey = v.phase;
    if (v.phase === 'lobby') panelKey += v.hostId + '/' + v.rounds + '/' + [...this.roster.values()].map((r) => `${r.id}${r.name}${r.connected}`).join();
    if (v.phase === 'lobby') panelKey += `/${v.mgPick}/${v.mgOnly}/${v.mapId}/${this.lobbyHint}`;
    if (v.phase === 'end') panelKey += v.ranking.join(',') + v.hostId + this.ceremonyResults;
    if (panelKey !== this.lastPanelKey) {
      this.lastPanelKey = panelKey;
      this.renderPanel(v, t);
    }
  }

  /** cards in turn order, numbered (order = last minigame placement) */
  private renderCards(v: GameView) {
    const byOrder = [...v.players].sort((a, b) => v.order.indexOf(a.id) - v.order.indexOf(b.id));
    for (const [id, c] of this.cardEls) if (!v.players.some((p) => p.id === id)) { c.remove(); this.cardEls.delete(id); }
    byOrder.forEach((p, i) => {
      let c = this.cardEls.get(p.id);
      if (!c) { c = playerCard(); this.cardEls.set(p.id, c); }
      const q = (sel: string) => c.querySelector<HTMLElement>(sel)!;
      const offline = this.roster.get(p.id)?.connected === false;
      c.classList.toggle('active', p.id === v.activeId);
      c.classList.toggle('me', p.id === this.myId);
      c.classList.toggle('offline', offline);
      c.style.setProperty('--c', this.color(p.id));
      setValue(q('.pos'), `${v.order.indexOf(p.id) + 1}`);
      q('.n').textContent = this.name(p.id);
      q('.tag').textContent = offline ? 'offline' : p.id === this.myId ? 'Du' : '';
      setValue(q('.trophies'), `${p.trophies}`);
      setValue(q('.coins'), `${p.coins}`);
      q('.shield').classList.toggle('on', !!p.shield);
      q('.bag').childNodes.forEach((slot, k) => setValue(slot as Element, p.items[k] ? ITEMS[p.items[k]].icon : ''));
      q('.fill').style.width = `${(p.hp / RULES.maxHp) * 100}%`;
      setValue(q('.life b'), `${p.hp}`);
      if (this.cards.children[i] !== c) this.cards.insertBefore(c, this.cards.children[i] ?? null);
    });
  }

  private updateInventory(v: GameView, items: ItemId[], usable: boolean) {
    const hb = v.phase === 'minigame' && v.mg?.stage === 'play' ? this.mgHotbar : null;
    const key = JSON.stringify([items, usable, this.armed, v.phase, hb]);
    if (key === this.lastInvKey) return;
    this.lastInvKey = key;
    if (hb) {
      // minigame weapons in the same slots as the board's items (keys 1-4, active one raised)
      setHudVisible(this.inventory, true);
      this.inventory.replaceChildren(...hb.slots.map((s, i) => {
        const slot = el('div', 'slot usable' + (hb.active === i ? ' armed' : ''));
        slot.append(slotKey(i), el('span', 'icon', s.icon), el('span', 'label', s.name));
        return slot;
      }));
      return;
    }
    setHudVisible(this.inventory, v.phase === 'board');
    this.inventory.replaceChildren(...Array.from({ length: ITEM_RULES.maxItems }, (_, i) => {
      const it = items[i];
      const slot = el('div', 'slot' + (it ? '' : ' empty') + (it && ITEMS[it].special ? ' special' : '') + (usable && it ? ' usable' : '') + (this.armed === i ? ' armed' : ''));
      slot.append(slotKey(i), el('span', 'icon', it ? ITEMS[it].icon : ''), el('span', 'label', it ? ITEMS[it].name : 'leer'));
      return slot;
    }));
  }

  private renderDecision(key: string, v: GameView) {
    const d = this.decision;
    this.decisionBar = null;
    d.classList.remove('special');
    if (!key) { setHudVisible(d, false); return; }
    d.replaceChildren();
    setHudVisible(d, true);
    const opt = (k: string, label: string, kind = '') => {
      const o = el('div', 'opt ' + kind);
      o.append(hintEl('span', 'key', k), el('span', 'label', label));
      return o;
    };
    const opts = el('div', 'opts');
    const [step, arg, sel] = key.split(':');
    if (step === 'roll') {
      d.append(el('div', 'icon', '🎲'), el('div', 'title', 'Würfeln!'), el('div', 'sub', 'Wirf den Würfel in Blickrichtung'));
      opts.append(opt('{Klick / E|RT}', 'Werfen', 'primary'));
      if (arg === 'true') opts.append(opt('{1 – 4|DPad}', 'Item benutzen'));
    } else if (step === 'roam') {
      d.append(el('div', 'icon', '🧭'), el('div', 'title', 'Streifzug!'), el('div', 'sub', 'Lauf frei herum und setz von dort noch ein Item ein'));
      if (arg === 'true') opts.append(opt('{1 – 4|DPad}', 'Item wählen', 'primary'));
      opts.append(opt('{Q|B}', 'Zurück aufs Feld'));
    } else if (step === 'aim') {
      const def = ITEMS[arg as ItemId];
      const verb = USE_VERB[def.id] ?? (def.aim === 'ray' ? 'Schießen' : 'Benutzen');
      if (def.special) d.classList.add('special');
      d.append(el('div', 'icon', def.icon), el('div', 'title', def.special ? `★ ${def.name}` : def.name), el('div', 'sub', def.desc));
      if (def.aim !== 'none') d.append(el('div', 'aiminfo', this.aimInfo));
      opts.append(opt('{Klick / E|RT}', verb, 'primary'));
      if (def.aim === 'ray') opts.append(opt('{Rechtsklick halten|LT}', arg === 'rifle' ? 'Zielfernrohr' : 'Zielen'));
      if (def.aim === 'tile') d.append(el('div', 'sub', 'Schau auf ein Feld'));
      opts.append(opt('{Q|B}', 'Weglegen'));
      if (v.roaming) d.append(el('div', 'sub', '🧭 Streifzug läuft'));
    } else if (step === 'choosePath') {
      d.append(el('div', 'icon', '🔀'), el('div', 'title', 'Abzweigung'), el('div', 'sub', 'Schau auf einen Pfeil'));
      opts.append(opt('{Klick / E|RT}', 'Diesen Weg', 'primary'));
    } else if (step === 'shop') {
      d.append(el('div', 'icon', '🏆'), el('div', 'title', 'Trophäe kaufen?'), el('div', 'sub', `Kostet ${RULES.trophyCost} 🪙`));
      opts.append(opt('{Klick / E|RT}', 'Kaufen', 'primary'), opt('{Rechtsklick / Q|B}', 'Weiter'));
    } else if (step === 'itemShop') {
      const me = v.players.find((p) => p.id === this.myId);
      d.append(el('div', 'icon', '🛒'), el('div', 'title', 'Item-Shop'), el('div', 'sub', `Du hast ${me?.coins ?? 0} 🪙`));
      const offers = el('div', 'offers');
      v.shopOffers.forEach((id, i) => {
        const def = ITEMS[id];
        const afford = (me?.coins ?? 0) >= def.price;
        const o = el('div', 'offer' + (i === Number(sel) ? ' sel' : '') + (afford ? '' : ' poor'));
        o.append(el('div', 'oicon', def.icon), el('div', 'oname', def.name), el('div', 'oprice', `${def.price} 🪙`), el('div', 'odesc', def.desc));
        offers.append(o);
      });
      d.append(offers);
      opts.append(opt('{A / D|DLR}', 'Auswahl'), opt('{Klick / E|A}', 'Kaufen', 'primary'), opt('{Rechtsklick / Q|B}', 'Nichts'));
    }
    d.append(opts);
    const bar = el('div', 'bar');
    this.decisionBar = el('div', 'fill');
    bar.append(this.decisionBar);
    d.append(bar);
  }

  /** Minigame HUD: intro card, timer/status/scoreboard while playing, results card. */
  private updateMinigame(v: GameView) {
    const m = v.mg;
    setHudVisible(this.mgTop, !!m && m.stage === 'play');
    setHudVisible(this.mgCard, !!m && m.stage !== 'play');
    if (!m) { this.lastMgKey = ''; return; }
    const info = getMinigame(m.id)?.info;
    const secs = Math.ceil(this.mgLeft() / 1000);
    if (m.stage === 'play') {
      const text = `${info?.icon ?? ''} ${secs}s`;
      if (this.mgTimer.textContent !== text) this.mgTimer.textContent = text;
      this.mgTimer.classList.toggle('urgent', secs <= 5);
    } else if (m.stage === 'intro') {
      const text = secs > 0 ? `Los in ${secs}` : 'Los!';
      if (this.mgCount.textContent !== text) this.mgCount.textContent = text;
      this.introTotal = Math.max(this.introTotal, this.mgLeft());
      this.introBar.style.transform = `scaleX(${this.mgLeft() / this.introTotal})`;
    }
    const key = JSON.stringify(m.stage === 'play' ? [m.id, m.stage, m.scores, m.out, m.status, this.mgHud] : [m.id, m.stage, m.ranking]);
    if (key === this.lastMgKey) return;
    this.lastMgKey = key;
    if (m.stage === 'play') {
      const board = el('div', 'mgscores');
      const sorted = [...m.participants].sort((a, b) => (m.scores[b] ?? 0) - (m.scores[a] ?? 0));
      for (const id of sorted) {
        const out = m.out.includes(id);
        const row = el('div', 'row' + (out ? ' out' : '') + (id === this.myId ? ' me' : ''));
        row.style.setProperty('--c', this.color(id));
        row.append(el('span', 'n', this.name(id)), el('span', 's', out ? '✖' : `${m.scores[id] ?? 0}`));
        board.append(row);
      }
      while (this.mgTop.lastChild && this.mgTop.lastChild !== this.mgTimer) this.mgTop.lastChild.remove();
      if (!this.mgTimer.parentNode) this.mgTop.append(this.mgTimer);
      this.mgTop.append(
        ...(m.status ? [hintEl('div', 'status', m.status)] : []),
        ...(this.mgHud ? [hintEl('div', 'hudline', this.mgHud)] : []),
        board,
      );
    } else if (m.stage === 'intro') {
      // one chip per control instead of one long run-on line
      const keys = el('div', 'controls chips');
      for (const part of (info?.controls ?? '').split(' · ')) if (part) keys.append(hintEl('span', 'chip', part));
      const bar = el('div', 'bar');
      bar.append(this.introBar);
      this.introTotal = Math.max(1, this.mgLeft());
      this.mgCard.replaceChildren(
        el('div', 'icon', info?.icon ?? '🎮'),
        el('div', 'kicker', 'Minigame'),
        el('div', 'title', info?.name ?? m.id),
        el('div', 'desc', info?.description ?? ''),
        keys,
        this.mgCount,
        bar,
      );
    } else {
      const list = el('ol');
      let place = 0, row = 0;
      for (const group of m.ranking) {
        const reward = m.ranking.length > 1 && group === m.ranking[m.ranking.length - 1] ? 0 : RULES.minigameRewards[place] ?? 0;
        for (const id of group) {
          const li = el('li', `p${place + 1}${id === this.myId ? ' me' : ''}`);
          li.style.setProperty('--c', this.color(id));
          li.style.animationDelay = `${150 + row++ * 90}ms`;
          li.append(el('span', 'place', `${place + 1}`), el('span', 'n', this.name(id)), el('span', 'r', reward ? `+${reward} 🪙` : ''));
          list.append(li);
        }
        place += group.length;
      }
      this.mgCard.replaceChildren(el('div', 'kicker', `${info?.icon ?? ''} ${info?.name ?? ''}`), el('div', 'title', 'Ergebnis'), list,
        el('div', 'controls', 'Die Platzierung bestimmt die Zugreihenfolge der nächsten Runde.'));
    }
  }

  /** Minigame vote (everyone, 3 options) or Spielwahl (one chooser, 4 options). Keys 1-4 / D-pad. */
  private updateMgVote(v: GameView) {
    const mv = v.mgVote;
    if (!mv) {
      if (this.lastMgVoteKey) { setHudVisible(this.mgVoteEl, false); this.lastMgVoteKey = ''; this.mgVoteWon = -1; }
      return;
    }
    const key = JSON.stringify([mv, this.mgVoteWon, this.voteSel]);
    if (key !== this.lastMgVoteKey) {
      const fresh = this.lastMgVoteKey === '';
      this.lastMgVoteKey = key;
      const solo = mv.chooser >= 0;
      const canPick = solo ? mv.chooser === this.myId : v.players.some((p) => p.id === this.myId);
      const mine = mv.votes[this.myId];
      const opts = el('div', fresh ? 'opts fresh' : 'opts');
      mv.options.forEach((id, i) => {
        const info = getMinigame(id)?.info;
        const o = el('div', 'opt' + (mine === i ? ' mine' : '') + (this.mgVoteWon === i ? ' won' : '') + (canPick && this.voteSel === i ? ' cur' : ''));
        const dots = el('div', 'dots');
        for (const [pid, c] of Object.entries(mv.votes)) {
          if (c !== i) continue;
          const d = el('i');
          d.style.setProperty('--c', this.color(Number(pid)));
          d.title = this.name(Number(pid));
          dots.append(d);
        }
        o.append(...(canPick ? [el('div', 'key', String(i + 1))] : []), el('div', 'icon', info?.icon ?? '🎮'), el('div', 'name', info?.name ?? id),
          el('div', 'desc', info?.description ?? ''), dots);
        opts.append(o);
      });
      const decided = this.mgVoteWon >= 0;
      this.mgVoteEl.classList.toggle('decided', decided);
      const title = decided ? `${getMinigame(mv.options[this.mgVoteWon])?.info.name ?? ''}!`
        : solo ? (mv.chooser === this.myId ? 'Du wählst das nächste Minigame' : `${this.name(mv.chooser)} wählt das Minigame`) : 'Welches Minigame?';
      const foot = decided ? 'Gleich geht\'s los …'
        : canPick ? (mine === undefined ? `{Taste ${mv.options.map((_, i) => i + 1).join(' / ')}|DLR} wählen` : 'Du kannst noch umentscheiden')
          : solo ? '🎮 Spielwahl eingesetzt' : 'Zuschauer stimmen nicht ab';
      const footEl = el('div', 'foot'), line = hintEl('span', '', foot);
      footEl.append(line);
      if (canPick && !decided && mine === undefined) line.append(padOnly(' · {A} bestätigen'));
      const bar = el('div', 'bar');
      this.mgVoteBar = el('div', 'fill');
      bar.append(this.mgVoteBar);
      this.mgVoteEl.replaceChildren(el('div', 'kicker', solo ? '🎮 Spielwahl' : '🗳️ Abstimmung'), el('div', 'title', title), opts, footEl, bar);
      if (fresh || this.mgVoteTotal < v.timeLeftMs) this.mgVoteTotal = Math.max(1, v.timeLeftMs);
    }
    setHudVisible(this.mgVoteEl, true);
    if (this.mgVoteBar && this.mgVoteWon < 0) {
      const left = Math.max(0, v.timeLeftMs - (performance.now() - this.receivedAt));
      this.mgVoteBar.style.transform = `scaleX(${Math.min(1, left / this.mgVoteTotal)})`;
    }
  }

  private updateVote(v: GameView) {
    const vt = v.vote;
    const left = vt ? Math.ceil(Math.max(0, vt.timeLeftMs - (performance.now() - this.receivedAt)) / 1000) : 0;
    const key = vt ? `${vt.yes.join(',')}/${vt.needed}/${left}` : '';
    if (key === this.lastVoteKey) return;
    this.lastVoteKey = key;
    setHudVisible(this.voteEl, !!vt);
    if (!vt) return;
    const what = v.phase === 'minigame' ? 'Minigame' : 'Zug';
    const voted = vt.yes.includes(this.myId);
    this.voteEl.textContent = `⛔ ${this.name(vt.by)} will den ${what} abbrechen · ${vt.yes.length}/${vt.needed} · ${voted ? 'du hast zugestimmt' : 'X = zustimmen'} · ${left}s`;
  }

  private renderPanel(v: GameView, t: number) {
    const p = this.panel;
    const visible = v.phase !== 'board' && v.phase !== 'minigame' && (v.phase !== 'end' || this.ceremonyResults);
    if (!visible) { setHudVisible(p, false); return; }
    p.replaceChildren();
    p.classList.toggle('end', v.phase === 'end');
    setHudVisible(p, true);
    const isHost = v.hostId === this.myId;
    const go = (text: string) => hintEl('div', 'go' + (isHost ? ' host' : ''), isHost ? text : 'Warte auf den Host …');
    if (v.phase === 'lobby') {
      p.append(el('h2', '', 'Lobby'));
      // one place per possible player, so joining never changes the card's size
      const here = [...this.roster.values()].filter((r) => r.connected);
      const list = el('ul', 'seats');
      for (let i = 0; i < MAX_PLAYERS; i++) {
        const r = here[i];
        const li = el('li', r ? (r.id === this.myId ? 'me' : '') : 'free');
        if (r) {
          li.style.setProperty('--c', r.color);
          li.append(el('span', 'n', r.name), ...(r.id === v.hostId ? [el('span', 'tag', 'Host')] : []));
        } else li.textContent = 'frei';
        list.append(li);
      }
      const map = getMap(v.mapId);
      const mg = v.mgPick ? getMinigame(v.mgPick)?.info : null;
      const short = mg?.minPlayers && here.length < mg.minPlayers;
      const tile = (key: string, label: string, value: string, sub: Node) => {
        const t = el('div', 'tile');
        const head = el('div', 'label', label);
        if (isHost) head.append(hintEl('span', 'key', key));
        const s = el('div', 'sub');
        s.append(sub);
        t.append(head, el('div', 'value', value), s);
        return t;
      };
      const tiles = el('div', 'tiles');
      tiles.append(
        tile('{R|Y}', 'Runden', `${v.rounds}`, document.createTextNode('bis zur Siegerehrung')),
        tile('{B|}', 'Karte', map.name, document.createTextNode(`${map.size} · ${map.players} Spieler`)),
        tile('{M|}', 'Minigame', mg ? `${mg.icon} ${mg.name}` : '🎲 Zufall',
          renderHint(short ? `ab ${mg!.minPlayers} Spielern, sonst Abstimmung` : `${v.mgOnly ? 'nur Minigames' : 'mit Brettspiel'}${isHost ? ' · {N|}' : ''}`)),
      );
      p.append(list, ...(this.lobbyExtra ? [this.lobbyExtra] : []), tiles, el('p', 'mapdesc', map.description), go('{Enter|Start} Spiel starten'));
      if (this.lobbyHint) p.append(hintEl('p', 'seathint', this.lobbyHint));
    } else if (v.phase === 'end') {
      p.append(el('h2', '', '🏆 Siegerehrung'));
      const list = el('ol');
      v.ranking.forEach((id, i) => {
        const pl = v.players.find((x) => x.id === id);
        const li = el('li', id === this.myId ? 'me' : '');
        li.style.setProperty('--c', this.color(id));
        li.style.animationDelay = `${i * 90}ms`;
        li.append(el('span', 'place', `${i + 1}`), el('span', 'n', this.name(id)), el('span', 'r', `🏆 ${pl?.trophies ?? 0}`), el('span', 'r', `🪙 ${pl?.coins ?? 0}`));
        list.append(li);
      });
      p.append(list, go('{Enter|Start} Zurück zur Lobby'));
    }
  }
}
