import { prefs } from '../prefs.ts';

/*
 * Graphics quality: 'low' is the plain look (integrated graphics), 'high' adds grass, richer trees,
 * glossy materials and nicer sky/water, 'ultra' adds ambient occlusion, sun shafts, soft shadows and
 * much denser vegetation. 'auto' picks low or high from the GPU name. Resolved once per page load
 * (changing it in the menu asks for a reload).
 */

export type Quality = 'low' | 'high' | 'ultra';

function gpuName(): string {
  const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

/** dedicated (or big Apple) GPUs; everything unknown stays on 'low' so weak machines never get slower */
function autoQuality(): Quality {
  const name = gpuName();
  if (/swiftshader|llvmpipe|softpipe|basic render/i.test(name)) return 'low';
  return /geforce (rtx|gtx (1[06-9]|9[78]0))|quadro|rtx a\d|radeon (rx (5[6-9]\d|[5-9]\d{3})|pro (w|vii))|arc\W*(tm\W*)?[ab][57]\d\d|apple m\d+ (pro|max|ultra)/i.test(name) ? 'high' : 'low';
}

const forced = new URLSearchParams(location.search).get('q');
const wanted = forced === 'low' || forced === 'high' || forced === 'ultra' ? forced : prefs.quality;

export const quality: Quality = wanted === 'auto' ? autoQuality() : wanted;
/** high or ultra */
export const fancy = quality !== 'low';
export const ultra = quality === 'ultra';
export const QUALITY_LABEL: Record<Quality, string> = { low: 'Niedrig', high: 'Hoch', ultra: 'Ultra' };
