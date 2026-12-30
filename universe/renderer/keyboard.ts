import type { UniverseRunner } from './runner';

/** One press of an arrow turns the camera as far as a drag of this many px. */
const TURN_PX = 24;
const ZOOM_STEP = 1.15;
/** Where the controls open, from the pane's top left corner, px. */
const MENU_INSET = 16;

const TURNS: Record<string, [number, number]> = {
  ArrowLeft: [-TURN_PX, 0],
  ArrowRight: [TURN_PX, 0],
  ArrowUp: [0, -TURN_PX],
  ArrowDown: [0, TURN_PX]
};

/**
 * The universe with the keyboard, while the pane itself has the focus (a key pressed in one of its controls is that
 * control's): Space pauses, the arrows turn the camera the way a drag does, + and − zoom about the middle, and Shift+F10
 * or the Menu key opens the controls. Returns the cleanup.
 */
export function attachUniverseKeys(
  pane: HTMLElement,
  runner: UniverseRunner,
  hooks: { openControls: (clientX: number, clientY: number) => void }
): () => void {
  let menuKey = false;

  const act = (e: KeyboardEvent): boolean => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      const r = pane.getBoundingClientRect();
      menuKey = true;
      hooks.openControls(r.left + MENU_INSET, r.top + MENU_INSET);
      return true;
    }
    if (e.key === ' ') {
      if (!e.repeat) runner.set('paused', !runner.controls.paused);
      return true;
    }
    const turn = TURNS[e.key];
    if (turn) {
      runner.rotateBy(...turn);
      return true;
    }
    const zoom = e.key === '+' || e.key === '=' ? ZOOM_STEP : e.key === '-' ? 1 / ZOOM_STEP : 0;
    if (!zoom) return false;
    const r = pane.getBoundingClientRect();
    runner.zoomBy(zoom, r.width / 2, r.height / 2);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    menuKey = false;
    if (e.target !== pane || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    if (act(e)) e.preventDefault();
  };
  // The browser follows the menu key with a contextmenu event of its own, which would open a second menu.
  const onContextMenu = (e: MouseEvent) => {
    if (!menuKey) return;
    menuKey = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onPointerDown = () => {
    menuKey = false;
  };

  pane.addEventListener('keydown', onKeyDown);
  window.addEventListener('contextmenu', onContextMenu, true);
  pane.addEventListener('pointerdown', onPointerDown, true);
  return () => {
    pane.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('contextmenu', onContextMenu, true);
    pane.removeEventListener('pointerdown', onPointerDown, true);
  };
}
