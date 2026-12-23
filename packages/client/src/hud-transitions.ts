interface HudTransition {
  visible: boolean;
  animation: Animation | null;
}

const transitions = new WeakMap<HTMLElement, HudTransition>();

/** Animate visibility without delaying state updates or leaving stale timers behind. */
export function setHudVisible(element: HTMLElement, visible: boolean, immediate = false) {
  const previous = transitions.get(element);
  if (!immediate && previous?.visible === visible) return;

  const wasHidden = element.hidden;
  const computedOpacity = Number.parseFloat(getComputedStyle(element).opacity);
  const opacity = wasHidden ? 0 : Number.isFinite(computedOpacity) ? computedOpacity : 1;
  previous?.animation?.cancel();

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (immediate || reducedMotion || typeof element.animate !== 'function') {
    element.hidden = !visible;
    transitions.set(element, { visible, animation: null });
    return;
  }
  if (!visible && wasHidden) {
    transitions.set(element, { visible, animation: null });
    return;
  }
  if (visible && !wasHidden && !previous) {
    transitions.set(element, { visible, animation: null });
    return;
  }

  element.hidden = false;
  const animation = element.animate([
    { opacity, translate: visible && wasHidden ? '0 8px' : '0 0' },
    { opacity: visible ? 1 : 0, translate: visible ? '0 0' : '0 6px' },
  ], {
    duration: visible ? 220 : 170,
    easing: visible ? 'cubic-bezier(.2,.8,.2,1)' : 'ease-in',
  });
  const state: HudTransition = { visible, animation };
  transitions.set(element, state);
  void animation.finished.then(() => {
    if (transitions.get(element) !== state) return;
    element.hidden = !visible;
    state.animation = null;
  }).catch(() => {});
}
