import { sanitizeLook, type AvatarLook } from '@party/shared/avatar.ts';
import { settings } from './input.ts';

/** Player preferences, remembered in this browser (localStorage, best effort). */
export interface Prefs {
  name: string;
  /** mouse sensitivity, rad per pixel */
  mouseSens: number;
  invertY: boolean;
  /** controller vibration */
  rumble: boolean;
  /** 0..1 */
  volume: number;
  /** F3 debug stats */
  showStats: boolean;
  /** rendering backend; 'auto' = WebGPU, except Firefox (WebGL2 until its WebGPU matures) */
  graphics: 'auto' | 'webgpu' | 'webgl2';
  /** figure per split-screen seat (0 = the main player), as picked in the lobby editor */
  looks: Partial<AvatarLook>[];
}

const KEY = 'party.prefs';
const ANIMALS = ['Otter', 'Fuchs', 'Dachs', 'Igel', 'Luchs', 'Biber', 'Elch', 'Wal', 'Panda', 'Koala'];

function load(): Prefs {
  const def: Prefs = {
    name: ANIMALS[Math.floor(Math.random() * ANIMALS.length)],
    mouseSens: 0.003,
    invertY: false,
    rumble: true,
    volume: 0.5,
    showStats: false,
    graphics: 'auto',
    looks: [],
  };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 16) : def.name,
      mouseSens: typeof raw.mouseSens === 'number' && raw.mouseSens > 0 && raw.mouseSens < 0.05 ? raw.mouseSens : def.mouseSens,
      invertY: typeof raw.invertY === 'boolean' ? raw.invertY : def.invertY,
      rumble: typeof raw.rumble === 'boolean' ? raw.rumble : def.rumble,
      volume: typeof raw.volume === 'number' ? Math.min(1, Math.max(0, raw.volume)) : def.volume,
      showStats: typeof raw.showStats === 'boolean' ? raw.showStats : def.showStats,
      graphics: raw.graphics === 'webgpu' || raw.graphics === 'webgl2' ? raw.graphics : 'auto',
      looks: Array.isArray(raw.looks) ? raw.looks.slice(0, 4).map(sanitizeLook) : [],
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
