import type { UniverseRunner } from './runner';

/** A press has to move this far before it becomes a drag, px: a plain click never is one. */
const DRAG_THRESHOLD = 4;

/** What the universe must leave alone: a control, a menu, a dialog. A press, a right-click or a wheel on any of these is theirs. */
const NOT_EMPTY_PAGE =
  '[data-card-name], button, a, input, textarea, select, label, [role="button"], [role="menu"], [role="dialog"], [role="listbox"], [contenteditable="true"], [data-universe-ui]';

export type UniverseMenuKind = 'main' | 'object';

export interface PointerHooks {
  /** Open one of the universe's menus at a point (client coordinates). */
  openMenu: (kind: UniverseMenuKind, clientX: number, clientY: number) => void;
}

/** How much one wheel step zooms: a trackpad pinch sends many small steps, a mouse wheel a few large ones. */
function zoomFactor(deltaY: number): number {
  const d = Math.max(-100, Math.min(100, deltaY));
  return Math.exp(-d * (Math.abs(deltaY) < 30 ? 0.012 : 0.0015));
}

/**
 * Looking at the universe with the mouse, in the Universe tab.
 *
 *   click          a body: select it (its path shows). Empty space: deselect. While aiming: the body to aim at.
 *   right-click    a body: its menu. Empty space: the controls.
 *   drag           turns the camera (or, with a spawn tool picked, throws out a new body; Shift turns instead).
 *   wheel          zooms toward the pointer (a trackpad pinch is the same); mid-throw it is the new body's depth speed.
 *   Escape         cancels an aim, or deselects.
 *
 * Nothing is stopped on `pointerdown`: a press only remembers what is under it. The pane acts only on empty background
 * (nothing under it that is a control, a menu or a dialog). A drag captures the pointer, and the click that follows its
 * release is swallowed once so letting go over a control does not press it. Returns the cleanup.
 */
export function attachUniversePointer(
  pane: HTMLElement,
  runner: UniverseRunner,
  hooks: PointerHooks
): () => void {
  type Press = {
    x0: number;
    y0: number;
    lastX: number;
    lastY: number;
    pointerId: number;
    body: ReturnType<UniverseRunner['pick']>;
    mode: 'press' | 'rotate' | 'spawn';
    shift: boolean;
  };
  let press: Press | null = null;
  let cursor: 'pick' | 'aim' | null = null;

  const toPage = (e: PointerEvent | MouseEvent) => {
    const r = pane.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const isEmpty = (target: EventTarget | null): boolean =>
    target instanceof Element && !target.closest(NOT_EMPTY_PAGE);

  let swallowTimer: ReturnType<typeof setTimeout> | undefined;

  const setCursor = (next: 'pick' | 'aim' | null) => {
    if (next === cursor) return;
    cursor = next;
    pane.classList.toggle('universe-pick', next === 'pick');
    pane.classList.toggle('universe-aim', next === 'aim');
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || !isEmpty(e.target)) return;
    const p = toPage(e);
    press = {
      x0: p.x,
      y0: p.y,
      lastX: p.x,
      lastY: p.y,
      pointerId: e.pointerId,
      body: runner.pick(p.x, p.y),
      mode: 'press',
      shift: e.shiftKey
    };
  };

  const startDrag = (e: PointerEvent, current: Press) => {
    const spawning =
      !current.body && runner.controls.tool !== 'none' && !current.shift && !runner.overlay.aim;
    current.mode = spawning ? 'spawn' : 'rotate';
    try {
      pane.setPointerCapture(current.pointerId);
    } catch {
      // The pointer is gone already; the drag ends on its own.
    }
    pane.classList.add('universe-drag');
    window.getSelection()?.removeAllRanges();
    runner.setHover(null);
    setCursor(null);
    if (spawning) runner.beginSpawn(current.x0, current.y0);
    void e;
  };

  const onMove = (e: PointerEvent) => {
    if (press && e.pointerId === press.pointerId) {
      // The button came up where this pane could not see it (outside the window): there is no press any more.
      if ((e.buttons & 1) === 0) {
        if (press.mode === 'spawn') runner.endSpawn(false);
        press = null;
        pane.classList.remove('universe-drag');
        return;
      }
      const p = toPage(e);
      if (press.mode === 'press') {
        if (Math.hypot(p.x - press.x0, p.y - press.y0) < DRAG_THRESHOLD) return;
        startDrag(e, press);
      }
      if (press.mode === 'spawn') runner.moveSpawn(p.x, p.y);
      else runner.rotateBy(p.x - press.lastX, p.y - press.lastY);
      press.lastX = p.x;
      press.lastY = p.y;
      e.preventDefault();
      return;
    }
    if (e.buttons === 0 && e.isPrimary) {
      const over = isEmpty(e.target);
      const p = toPage(e);
      const body = over ? runner.pick(p.x, p.y) : null;
      runner.setHover(body);
      setCursor(over && runner.overlay.aim ? 'aim' : body ? 'pick' : null);
    }
  };

  const swallowClick = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };

  const onUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    const finished = press;
    press = null;
    if (finished.mode === 'press') {
      // A press the system cancelled (a window blur, a gesture) is not a click.
      if (e.type === 'pointerup') runner.click(finished.body);
      return;
    }
    if (finished.mode === 'spawn') runner.endSpawn(e.type === 'pointerup');
    pane.classList.remove('universe-drag');
    try {
      pane.releasePointerCapture(finished.pointerId);
    } catch {
      // Already released.
    }
    // The click that follows the release belongs to the drag, not to whatever is under the pointer. A cancelled pointer
    // is followed by no click.
    if (e.type !== 'pointerup') return;
    window.addEventListener('click', swallowClick, { capture: true, once: true });
    clearTimeout(swallowTimer);
    swallowTimer = setTimeout(
      () => window.removeEventListener('click', swallowClick, { capture: true }),
      100
    );
  };

  const onLeave = () => {
    runner.setHover(null);
    setCursor(null);
  };

  const onContextMenu = (e: MouseEvent) => {
    if (!isEmpty(e.target)) return;
    e.preventDefault();
    const p = toPage(e);
    const body = runner.pick(p.x, p.y);
    runner.endAim();
    runner.setHover(null);
    if (body) {
      runner.select(body);
      hooks.openMenu('object', e.clientX, e.clientY);
    } else hooks.openMenu('main', e.clientX, e.clientY);
  };

  const onWheel = (e: WheelEvent) => {
    if (runner.overlay.spawn) {
      // Mid-throw, the wheel is the new body's speed in depth (scroll down = away).
      e.preventDefault();
      runner.addSpawnDepth(e.deltaY * 0.05);
      return;
    }
    // Nothing in this tab scrolls, so the wheel zooms (Ctrl or ⌘ with it, which is also a trackpad pinch, zooms too).
    if (!isEmpty(e.target)) return;
    e.preventDefault();
    const p = toPage(e);
    runner.zoomBy(zoomFactor(e.deltaY), p.x, p.y);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Escape inside one of the tab's own controls or menus belongs to that control.
    if (e.target instanceof Element && e.target.closest(NOT_EMPTY_PAGE)) return;
    if (runner.overlay.aim) {
      runner.endAim();
      setCursor(null);
    } else if (runner.overlay.selected) runner.select(null);
  };

  pane.addEventListener('pointerdown', onDown, true);
  pane.addEventListener('pointermove', onMove, true);
  pane.addEventListener('pointerup', onUp, true);
  pane.addEventListener('pointercancel', onUp, true);
  pane.addEventListener('pointerleave', onLeave);
  pane.addEventListener('contextmenu', onContextMenu);
  pane.addEventListener('wheel', onWheel, { capture: true, passive: false });
  window.addEventListener('keydown', onKeyDown);
  return () => {
    pane.removeEventListener('pointerdown', onDown, true);
    pane.removeEventListener('pointermove', onMove, true);
    pane.removeEventListener('pointerup', onUp, true);
    pane.removeEventListener('pointercancel', onUp, true);
    pane.removeEventListener('pointerleave', onLeave);
    pane.removeEventListener('contextmenu', onContextMenu);
    pane.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('click', swallowClick, { capture: true });
    clearTimeout(swallowTimer);
    if (runner.overlay.spawn) runner.endSpawn(false);
    pane.classList.remove('universe-pick', 'universe-aim', 'universe-drag');
  };
}
