import { settings } from './input.ts';

/** Player preferences, remembered in this browser (localStorage, best effort). */
export interface Prefs {
  name: string;
  /** mouse sensitivity, rad per pixel */
  mouseSens: number;
  invertY: boolean;
  /** controller vibration */
  rumble: boolean;
  /** effects, 0..1 */
  volume: number;
  /** radio, MUSIC_MIN..1: the music can be turned down, never off */
  music: number;
  /** F3 debug stats */
  showStats: boolean;
  /** rendering backend; 'auto' = WebGPU, except Firefox (WebGL2 until its WebGPU matures) */
  graphics: 'auto' | 'webgpu' | 'webgl2';
  /** visual detail, see gfx/quality.ts; 'auto' = from the GPU */
  quality: 'auto' | 'low' | 'high' | 'ultra';
}

const KEY = 'party.prefs';
export const MUSIC_MIN = 0.25;
const MUSIC_DEFAULT = 0.45;
/** slider position -> audio volume (squared = even steps by ear); whatever comes in, the result stays audible */
export function musicGain(v: number): number {
  const c = Number.isFinite(v) ? Math.min(1, Math.max(MUSIC_MIN, v)) : MUSIC_DEFAULT;
  return c * c;
}
const ANIMALS = ['Otter', 'Fuchs', 'Dachs', 'Igel', 'Luchs', 'Biber', 'Elch', 'Wal', 'Panda', 'Koala'];

function load(): Prefs {
  const def: Prefs = {
    name: ANIMALS[Math.floor(Math.random() * ANIMALS.length)],
    mouseSens: 0.003,
    invertY: false,
    rumble: true,
    volume: 0.5,
    music: MUSIC_DEFAULT,
    showStats: false,
    graphics: 'auto',
    quality: 'auto',
  };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 16) : def.name,
      mouseSens: typeof raw.mouseSens === 'number' && raw.mouseSens > 0 && raw.mouseSens < 0.05 ? raw.mouseSens : def.mouseSens,
      invertY: typeof raw.invertY === 'boolean' ? raw.invertY : def.invertY,
      rumble: typeof raw.rumble === 'boolean' ? raw.rumble : def.rumble,
      volume: typeof raw.volume === 'number' ? Math.min(1, Math.max(0, raw.volume)) : def.volume,
      music: typeof raw.music === 'number' && Number.isFinite(raw.music) ? Math.min(1, Math.max(MUSIC_MIN, raw.music)) : def.music,
      showStats: typeof raw.showStats === 'boolean' ? raw.showStats : def.showStats,
      graphics: raw.graphics === 'webgpu' || raw.graphics === 'webgl2' ? raw.graphics : 'auto',
      quality: raw.quality === 'low' || raw.quality === 'high' || raw.quality === 'ultra' ? raw.quality : 'auto',
    };
  } catch { return def; }
}

export const prefs: Prefs = load();

export function savePrefs() {
  settings.mouseSens = prefs.mouseSens;
  settings.invertY = prefs.invertY;
  settings.rumble = prefs.rumble;
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

// apply on load
settings.mouseSens = prefs.mouseSens;
settings.invertY = prefs.invertY;
settings.rumble = prefs.rumble;
