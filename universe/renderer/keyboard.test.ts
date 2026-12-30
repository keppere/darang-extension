// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachUniverseKeys } from './keyboard';
import type { UniverseRunner } from './runner';

let pane: HTMLDivElement;
let detach: () => void;
const controls = { paused: false };
const set = vi.fn();
const rotateBy = vi.fn();
const zoomBy = vi.fn();
const openControls = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  controls.paused = false;
  pane = document.createElement('div');
  pane.tabIndex = 0;
  pane.innerHTML = '<button>x</button>';
  pane.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 800 }) as DOMRect;
  document.body.appendChild(pane);
  const runner = { controls, set, rotateBy, zoomBy } as unknown as UniverseRunner;
  detach = attachUniverseKeys(pane, runner, { openControls });
});

afterEach(() => {
  detach();
  pane.remove();
});

function press(key: string, init: KeyboardEventInit = {}, on: Element = pane): boolean {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  on.dispatchEvent(e);
  return e.defaultPrevented;
}

describe('the universe’s keys', () => {
  it('pauses and resumes with Space, once per press', () => {
    expect(press(' ')).toBe(true);
    expect(set).toHaveBeenLastCalledWith('paused', true);
    controls.paused = true;
    press(' ', { repeat: true });
    expect(set).toHaveBeenCalledTimes(1);
    press(' ');
    expect(set).toHaveBeenLastCalledWith('paused', false);
  });

  it('turns with the arrows and zooms about the middle with + and −', () => {
    press('ArrowLeft');
    press('ArrowDown');
    expect(rotateBy.mock.calls).toEqual([
      [-24, 0],
      [0, 24]
    ]);
    press('+', { shiftKey: true });
    press('-');
    const [zoomIn, zoomOut] = zoomBy.mock.calls;
    expect(zoomIn![0]).toBeGreaterThan(1);
    expect(zoomIn!.slice(1)).toEqual([500, 400]);
    expect(zoomIn![0] * zoomOut![0]).toBeCloseTo(1, 9);
  });

  it('opens the controls inside the pane with Shift+F10 or the Menu key, and not a second menu', () => {
    press('F10', { shiftKey: true });
    press('ContextMenu');
    expect(openControls.mock.calls).toEqual([
      [116, 66],
      [116, 66]
    ]);
    const other = vi.fn();
    pane.addEventListener('contextmenu', other);
    const menu = () =>
      pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu()).toBe(false); // the browser's own, right after the key
    expect(other).not.toHaveBeenCalled();
    menu(); // a right-click later
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('leaves keys alone that belong to a control, a shortcut or nobody, and stops after the cleanup', () => {
    press(' ', {}, pane.querySelector('button')!);
    expect(press('ArrowLeft', { altKey: true })).toBe(false);
    expect(press('+', { ctrlKey: true })).toBe(false);
    expect(press('F10')).toBe(false);
    expect(press('a')).toBe(false);
    detach();
    press(' ');
    for (const fn of [set, rotateBy, zoomBy, openControls]) expect(fn).not.toHaveBeenCalled();
  });
});
