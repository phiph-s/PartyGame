/*
 * Procedural sound effects with plain WebAudio: no asset files, tiny, instant.
 * Placeholders with character; real samples can replace them later behind the same names.
 * Browsers only allow audio after a user gesture, so the context is resumed on first input.
 */

export type Sfx =
  | 'diceHit' | 'diceThrow' | 'reveal' | 'hop' | 'land' | 'coin' | 'coinLoss'
  | 'damage' | 'heal' | 'trophy' | 'death' | 'turn' | 'turnOther' | 'round' | 'click' | 'select'
  | 'stepGrass' | 'stepStone' | 'stepWood' | 'stepSand' | 'stepWater'
  | 'shotgun' | 'rifle' | 'mg' | 'magnet' | 'itemGet' | 'buy' | 'trapSet' | 'trapHit' | 'equip' | 'hitMarker'
  | 'grenadeThrow' | 'explosion' | 'meteorFall' | 'boomerang' | 'swap' | 'warp' | 'tornado' | 'shieldUp' | 'shieldDown' | 'shieldHit'
  | 'itemSteal' | 'turbo' | 'specialGet' | 'fizzle' | 'tripleDice' | 'tick'
  | 'magOut' | 'magIn' | 'bolt' | 'shell' | 'dryFire' | 'heartbeat' | 'killConfirm' | 'tune';

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  volume = 0.5;
  /** listener position for distance attenuation */
  listener = { x: 0, y: 0, z: 0 };

  constructor() {
    const unlock = () => {
      this.ensure();
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  private ensure() {
    if (this.ctx) return;
    try {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      // gentle compressor keeps stacked effects from clipping
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 0.5;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch { this.ctx = null; }
  }

  /** Play an effect. `at` = world position for distance attenuation, `gain` scales loudness. */
  play(name: Sfx, opts: { at?: { x: number; y: number; z: number }; gain?: number; pitch?: number } = {}) {
    const ctx = this.ctx, out = this.master;
    if (!ctx || !out || ctx.state !== 'running') return;
    let g = opts.gain ?? 1;
    if (opts.at) {
      const l = this.listener;
      const d = Math.hypot(opts.at.x - l.x, opts.at.y - l.y, opts.at.z - l.z);
      g *= Math.max(0.08, 1 - d / 45);
    }
    const p = opts.pitch ?? 1;
    const t = ctx.currentTime + 0.001;
    const bus = ctx.createGain();
    bus.gain.value = g;
    bus.connect(out);

    const tone = (type: OscillatorType, f0: number, f1: number, start: number, dur: number, vol: number) => {
      const o = ctx.createOscillator(), e = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0 * p, t + start);
      o.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * p), t + start + dur);
      e.gain.setValueAtTime(0.0001, t + start);
      e.gain.exponentialRampToValueAtTime(vol, t + start + 0.006);
      e.gain.exponentialRampToValueAtTime(0.0001, t + start + dur);
      o.connect(e).connect(bus);
      o.start(t + start);
      o.stop(t + start + dur + 0.02);
    };
    const noise = (start: number, dur: number, vol: number, freq: number, q = 1, type: BiquadFilterType = 'bandpass') => {
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = ctx.createGain();
      s.buffer = this.noise;
      f.type = type; f.frequency.value = freq * p; f.Q.value = q;
      e.gain.setValueAtTime(vol, t + start);
      e.gain.exponentialRampToValueAtTime(0.0001, t + start + dur);
      s.connect(f).connect(e).connect(bus);
      s.start(t + start, Math.random() * 0.3);
      s.stop(t + start + dur + 0.02);
    };

    /** low-passed noise with a soft attack + a very low sine bump = muffled footfall */
    const thud = (dur: number, cutoff: number, vol: number, bodyHz: number) => {
      const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = ctx.createGain();
      src.buffer = this.noise;
      f.type = 'lowpass'; f.frequency.value = cutoff * p; f.Q.value = 0.5;
      e.gain.setValueAtTime(0.0001, t);
      e.gain.exponentialRampToValueAtTime(vol, t + 0.012); // soft attack: no click
      e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f).connect(e).connect(bus);
      src.start(t, Math.random() * 0.3);
      src.stop(t + dur + 0.02);
      const o = ctx.createOscillator(), og = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(bodyHz * p, t);
      o.frequency.exponentialRampToValueAtTime(bodyHz * 0.6 * p, t + dur);
      og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(vol * 0.6, t + 0.015);
      og.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(og).connect(bus);
      o.start(t);
      o.stop(t + dur + 0.02);
    };

    switch (name) {
      case 'diceHit': // wooden clack: short bright noise + tiny body tone
        noise(0, 0.05, 0.9, 2600 + Math.random() * 900, 3);
        tone('triangle', 900 + Math.random() * 300, 500, 0, 0.05, 0.25);
        break;
      case 'diceThrow':
        noise(0, 0.18, 0.25, 900, 0.8, 'highpass');
        break;
      case 'reveal':
        tone('triangle', 660, 660, 0, 0.12, 0.35);
        tone('triangle', 990, 990, 0.08, 0.25, 0.35);
        break;
      case 'hop':
        tone('sine', 260, 520, 0, 0.11, 0.3);
        break;
      case 'land':
        tone('sine', 150, 55, 0, 0.14, 0.55);
        noise(0, 0.06, 0.25, 400, 1, 'lowpass');
        break;
      case 'coin':
        tone('square', 988, 988, 0, 0.07, 0.12);
        tone('square', 1319, 1319, 0.07, 0.22, 0.12);
        break;
      case 'coinLoss':
        tone('square', 660, 640, 0, 0.08, 0.1);
        tone('square', 440, 420, 0.08, 0.2, 0.1);
        break;
      case 'damage':
        noise(0, 0.18, 0.7, 700, 0.7, 'lowpass');
        tone('sawtooth', 220, 70, 0, 0.25, 0.25);
        break;
      case 'heal':
        [523, 659, 784, 1047].forEach((f, i) => tone('sine', f, f, i * 0.06, 0.22, 0.25));
        break;
      case 'trophy':
        [523, 659, 784, 1047, 1319].forEach((f, i) => tone('triangle', f, f, i * 0.09, i === 4 ? 0.6 : 0.16, 0.3));
        break;
      case 'death':
        tone('triangle', 392, 98, 0, 0.7, 0.35);
        noise(0, 0.3, 0.3, 300, 0.8, 'lowpass');
        break;
      case 'turn':
        tone('sine', 784, 784, 0, 0.18, 0.35);
        tone('sine', 1175, 1175, 0.12, 0.35, 0.35);
        break;
      case 'turnOther':
        tone('sine', 587, 587, 0, 0.18, 0.18);
        break;
      case 'round':
        [392, 523, 659].forEach((f, i) => tone('triangle', f, f, i * 0.1, 0.3, 0.25));
        break;
      // footsteps: dull, soft thuds. Only low frequencies and soft attacks (no clicks);
      // surfaces differ just a little in color so they stay in the background.
      case 'stepGrass': thud(0.09, 380, 0.5, 85); break;
      case 'stepSand': thud(0.11, 300, 0.45, 75); break;
      case 'stepStone': thud(0.07, 520, 0.45, 110); break;
      case 'stepWood': thud(0.08, 450, 0.4, 130); break;
      case 'stepWater': thud(0.14, 700, 0.35, 70); break;
      case 'shotgun': // big low boom
        noise(0, 0.35, 1.0, 900, 0.6, 'lowpass');
        noise(0, 0.08, 0.6, 3000, 0.8);
        tone('sine', 110, 40, 0, 0.3, 0.7);
        break;
      case 'rifle': // sharp crack + tail
        noise(0, 0.05, 1.0, 4000, 0.9, 'highpass');
        noise(0.02, 0.4, 0.35, 700, 0.6, 'lowpass');
        tone('sine', 180, 60, 0, 0.15, 0.4);
        break;
      case 'mg': { // layered burst: weight, mechanism, muzzle pressure; small variation per shot
        const jitter = Math.random();
        tone('sine', 128 + jitter * 16, 42 + jitter * 8, 0, 0.13, 0.72); // deep punch
        noise(0.002 + jitter * 0.006, 0.024, 0.16, 1650 + jitter * 350, 2.2); // damped bolt click
        noise(0.014 + jitter * 0.006, 0.018, 0.09, 2350, 2.8);
        noise(0, 0.095, 0.58, 880 + jitter * 180, 0.55, 'lowpass'); // muzzle pressure
        noise(0.018, 0.045, 0.12, 3100, 1.1, 'highpass');
        tone('triangle', 96, 58, 0.018, 0.09, 0.22); // short body resonance
        break;
      }
      case 'magnet': // electric zap sweep
        tone('sawtooth', 1400, 220, 0, 0.3, 0.18);
        tone('sine', 300, 900, 0.05, 0.25, 0.25);
        break;
      case 'itemGet':
        [659, 880, 1175].forEach((f, i) => tone('triangle', f, f, i * 0.07, 0.18, 0.28));
        break;
      case 'buy':
        tone('square', 1047, 1047, 0, 0.06, 0.1);
        tone('square', 1568, 1568, 0.06, 0.18, 0.1);
        break;
      case 'trapSet':
        tone('square', 300, 200, 0, 0.05, 0.15);
        noise(0.03, 0.1, 0.4, 2500, 2);
        break;
      case 'trapHit':
        noise(0, 0.12, 0.8, 3500, 1.5);
        tone('sawtooth', 400, 90, 0, 0.3, 0.3);
        break;
      case 'equip': // gun out
        noise(0, 0.06, 0.4, 1800, 1.2);
        tone('triangle', 500, 700, 0.03, 0.05, 0.15);
        break;
      case 'hitMarker':
        tone('triangle', 1800, 1700, 0, 0.05, 0.25);
        break;
      case 'grenadeThrow': // whoosh + pin click
        tone('square', 2200, 1800, 0, 0.03, 0.08);
        noise(0.03, 0.3, 0.35, 1200, 0.7);
        break;
      case 'explosion': // deep boom with a crackly tail
        tone('sine', 90, 28, 0, 0.7, 0.9);
        noise(0, 0.9, 1.0, 600, 0.5, 'lowpass');
        noise(0, 0.25, 0.6, 2500, 0.6);
        noise(0.15, 0.6, 0.25, 4000, 0.5, 'highpass');
        break;
      case 'meteorFall': // descending howl
        tone('sawtooth', 1600, 120, 0, 1.25, 0.12);
        noise(0, 1.25, 0.3, 900, 0.6);
        break;
      case 'boomerang': // wobbling whoosh out and back
        for (let i = 0; i < 6; i++) noise(i * 0.16, 0.14, 0.35, 700 + (i % 2) * 500, 1.2);
        tone('triangle', 300, 600, 0, 0.45, 0.12);
        tone('triangle', 600, 300, 0.5, 0.45, 0.12);
        break;
      case 'swap':
        tone('sine', 300, 1200, 0, 0.35, 0.3);
        tone('sine', 1200, 300, 0, 0.35, 0.3);
        tone('triangle', 880, 1760, 0.4, 0.2, 0.25);
        break;
      case 'warp':
        tone('sine', 200, 1600, 0, 0.45, 0.35);
        noise(0, 0.45, 0.25, 3000, 2);
        tone('triangle', 1568, 1568, 0.45, 0.25, 0.25);
        break;
      case 'tornado': // roaring wind
        noise(0, 1.6, 0.6, 400, 0.4);
        noise(0.1, 1.4, 0.35, 1400, 1.5);
        tone('sine', 120, 220, 0, 1.6, 0.15);
        break;
      case 'shieldUp':
        [392, 587, 784, 1175].forEach((f, i) => tone('sine', f, f * 1.01, i * 0.05, 0.4, 0.2));
        noise(0, 0.3, 0.15, 5000, 2);
        break;
      case 'shieldDown':
        [784, 587, 392].forEach((f, i) => tone('sine', f, f, i * 0.06, 0.2, 0.15));
        break;
      case 'shieldHit': // glassy ping
        tone('sine', 2093, 2000, 0, 0.35, 0.3);
        tone('sine', 3136, 3000, 0, 0.25, 0.15);
        noise(0, 0.08, 0.3, 6000, 3);
        break;
      case 'itemSteal':
        tone('triangle', 1200, 400, 0, 0.18, 0.25);
        tone('square', 1568, 1568, 0.2, 0.1, 0.1);
        break;
      case 'turbo': // revving up: a warm low rev + a soft whoosh (no hiss)
        tone('triangle', 90, 360, 0, 0.45, 0.3);
        tone('sine', 60, 180, 0, 0.5, 0.25);
        noise(0.15, 0.35, 0.3, 900, 0.7);
        break;
      case 'specialGet': // fanfare-ish
        [523, 784, 1047, 1568].forEach((f, i) => tone('triangle', f, f, i * 0.08, i === 3 ? 0.5 : 0.15, 0.3));
        [659, 988].forEach((f, i) => tone('sine', f, f, 0.32 + i * 0.05, 0.4, 0.15));
        break;
      case 'fizzle':
        tone('square', 300, 150, 0, 0.18, 0.12);
        break;
      case 'tripleDice':
        [0, 0.07, 0.14].forEach((st) => noise(st, 0.05, 0.6, 2600 + Math.random() * 800, 3));
        tone('triangle', 660, 990, 0.15, 0.2, 0.25);
        break;
      case 'tick': // soft low roulette tick
        tone('triangle', 520, 430, 0, 0.035, 0.14);
        break;
      case 'tune': // between two stations: static with a heterodyne whistle
        noise(0, 0.7, 0.22, 1800, 0.5);
        noise(0.05, 0.45, 0.14, 4200, 1.5);
        tone('sine', 2600, 500, 0, 0.3, 0.05);
        tone('sine', 700, 1900, 0.3, 0.3, 0.04);
        break;
      case 'magOut': // catch + magazine sliding out
        noise(0, 0.02, 0.55, 2600, 4);
        noise(0.04, 0.11, 0.3, 1100, 1.4);
        tone('square', 210, 150, 0.01, 0.05, 0.07);
        break;
      case 'magIn': // seated with a solid clack
        noise(0, 0.06, 0.2, 900, 1);
        noise(0.07, 0.03, 0.75, 1900, 3);
        tone('triangle', 170, 90, 0.07, 0.09, 0.3);
        break;
      case 'bolt': // rack back, slam forward
        noise(0, 0.05, 0.45, 2400, 2.5);
        noise(0.1, 0.035, 0.8, 3200, 3);
        tone('triangle', 260, 120, 0.1, 0.07, 0.2);
        break;
      case 'shell': // one shell into the tube
        noise(0, 0.025, 0.6, 1500, 3.5);
        tone('triangle', 320, 200, 0.015, 0.05, 0.18);
        break;
      case 'dryFire':
        noise(0, 0.018, 0.55, 3400, 5);
        tone('square', 900, 700, 0, 0.02, 0.06);
        break;
      case 'heartbeat':
        tone('sine', 62, 38, 0, 0.14, 0.8);
        tone('sine', 56, 34, 0.19, 0.16, 0.55);
        break;
      case 'killConfirm':
        tone('triangle', 1175, 1175, 0, 0.08, 0.3);
        tone('triangle', 1760, 1760, 0.07, 0.2, 0.25);
        noise(0, 0.03, 0.3, 4200, 3);
        break;
      case 'click':
        tone('square', 1400, 1100, 0, 0.03, 0.08);
        break;
      case 'select':
        tone('triangle', 880, 1320, 0, 0.08, 0.2);
        break;
    }
    setTimeout(() => bus.disconnect(), 2000);
  }
}
