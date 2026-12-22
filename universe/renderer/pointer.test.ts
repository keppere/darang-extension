// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { attachUniversePointer, type PointerHooks } from './pointer';
import type { UniverseRunner } from './runner';
import type { Body } from './types';

let page: HTMLDivElement;
let card: HTMLElement;
let cleanup: () => void;
const body = { id: 7 } as Body;
let picked: Body | null;
let aiming: 'aim' | 'orbit' | false;
let selected: Body | null;
let tool: string;
let spawning: object | null;
let r: Record<string, ReturnType<typeof vi.fn>>;
let openMenu: Mock<PointerHooks['openMenu']>;

/** The page's top left is at (100, 50) on screen. */
beforeEach(() => {
  page = document.createElement('div');
  page.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 800 }) as DOMRect;
  card = document.createElement('div');
  card.setAttribute('data-card-name', 'prod');
  card.innerHTML = '<button>open</button>';
  page.appendChild(card);
  document.body.appendChild(page);
  picked = body;
  aiming = false;
  selected = null;
  tool = 'none';
  spawning = null;
  r = {
    pick: vi.fn(() => picked),
    click: vi.fn(),
    select: vi.fn(),
    endAim: vi.fn(),
    setHover: vi.fn(),
    beginSpawn: vi.fn(() => (spawning = {})),
    moveSpawn: vi.fn(),
    endSpawn: vi.fn(() => (spawning = null)),
    addSpawnDepth: vi.fn(),
    rotateBy: vi.fn(),
    zoomBy: vi.fn()
  };
  openMenu = vi.fn<PointerHooks['openMenu']>();
  const runner = {
    ...r,
    controls: {
      get tool() {
        return tool;
      }
    },
    overlay: {
      get aim() {
        return aiming;
      },
      get selected() {
        return selected;
      },
      get spawn() {
        return spawning;
      }
    }
  } as unknown as UniverseRunner;
  cleanup = attachUniversePointer(page, runner, { openMenu: (k, x, y) => openMenu(k, x, y) });
});

afterEach(() => {
  cleanup();
  page.remove();
});

function pointer(
  type: string,
  x: number,
  y: number,
  extra: Record<string, unknown> = {},
  target: EventTarget = page
) {
  const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'pointermove' ? 1 : 0,
    isPrimary: true,
    pointerId: 1,
    shiftKey: false,
    ...extra
  });
  target.dispatchEvent(e);
  return e;
}

function mouse(type: string, x: number, y: number, target: EventTarget = page) {
  const e = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 2
  });
  target.dispatchEvent(e);
  return e;
}

function wheel(
  deltaY: number,
  extra: { ctrlKey?: boolean; metaKey?: boolean } = {},
  target: EventTarget = page
) {
  const e = Object.assign(new Event('wheel', { bubbles: true, cancelable: true }), {
    deltaY,
    clientX: 400,
    clientY: 300,
    ctrlKey: false,
    metaKey: false,
    ...extra
  });
  target.dispatchEvent(e);
  return e;
}

describe('a click', () => {
  it('on empty background goes to the universe, in page coordinates, and is not stopped', () => {
    const down = pointer('pointerdown', 300, 250);
    pointer('pointerup', 300, 250);
    expect(down.defaultPrevented).toBe(false);
    expect(r.pick).toHaveBeenCalledWith(200, 200);
    expect(r.click).toHaveBeenCalledWith(body);
  });

  it('on a card or a control is left entirely to the page', () => {
    const button = card.querySelector('button')!;
    pointer('pointerdown', 300, 250, {}, card);
    pointer('pointerup', 300, 250, {}, card);
    pointer('pointerdown', 300, 250, {}, button);
    pointer('pointerup', 300, 250, {}, button);
    expect(r.click).not.toHaveBeenCalled();
    expect(r.pick).not.toHaveBeenCalled();
  });

  it('on empty space with nothing under it clicks nothing, which deselects', () => {
    picked = null;
    pointer('pointerdown', 300, 250);
    pointer('pointerup', 300, 250);
    expect(r.click).toHaveBeenCalledWith(null);
  });

  it('is only a click if the pointer stays within a few pixels', () => {
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 302, 251);
    pointer('pointerup', 302, 251);
    expect(r.click).toHaveBeenCalledTimes(1);
    expect(r.rotateBy).not.toHaveBeenCalled();
  });
});

describe('a drag', () => {
  it('turns the camera by how far the pointer moved, and the click after it is swallowed', () => {
    const reached = vi.fn();
    document.body.addEventListener('click', reached);
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 320, 250);
    pointer('pointermove', 350, 260);
    expect(r.rotateBy).toHaveBeenCalledTimes(2);
    expect(r.rotateBy.mock.calls[0]).toEqual([20, 0]);
    expect(r.rotateBy.mock.calls[1]).toEqual([30, 10]);
    expect(page.classList.contains('universe-drag')).toBe(true);
    pointer('pointerup', 350, 260);
    expect(page.classList.contains('universe-drag')).toBe(false);
    expect(r.click).not.toHaveBeenCalled();
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(reached).not.toHaveBeenCalled(); // swallowed once
    card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(reached).toHaveBeenCalledTimes(1); // and only once
    document.body.removeEventListener('click', reached);
  });

  it('is not a click when the system cancels the press', () => {
    pointer('pointerdown', 300, 250);
    pointer('pointercancel', 300, 250);
    expect(r.click).not.toHaveBeenCalled();
  });

  it('can start on a body: it still turns the camera', () => {
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 330, 250);
    expect(r.rotateBy).toHaveBeenCalled();
    expect(r.click).not.toHaveBeenCalled();
  });

  it('throws out a new body when a spawn tool is picked and nothing is under the press', () => {
    tool = 'star';
    picked = null;
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 340, 250);
    expect(r.beginSpawn).toHaveBeenCalledWith(200, 200);
    expect(r.moveSpawn).toHaveBeenCalledWith(240, 200);
    expect(r.rotateBy).not.toHaveBeenCalled();
    pointer('pointerup', 340, 250);
    expect(r.endSpawn).toHaveBeenCalledWith(true);
  });

  it('turns the camera instead with Shift held, and does not throw out a body from on top of one', () => {
    tool = 'star';
    picked = null;
    pointer('pointerdown', 300, 250, { shiftKey: true });
    pointer('pointermove', 340, 250);
    expect(r.rotateBy).toHaveBeenCalled();
    expect(r.beginSpawn).not.toHaveBeenCalled();
    pointer('pointerup', 340, 250);
    picked = body;
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 340, 250);
    expect(r.beginSpawn).not.toHaveBeenCalled();
  });

  it('ends if the button came up where the page could not see it', () => {
    tool = 'star';
    picked = null;
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 340, 250);
    pointer('pointermove', 350, 250, { buttons: 0 });
    expect(r.endSpawn).toHaveBeenCalledWith(false);
    expect(page.classList.contains('universe-drag')).toBe(false);
  });
});

describe('a right-click', () => {
  it('on a body selects it and opens its menu', () => {
    const e = mouse('contextmenu', 300, 250);
    expect(e.defaultPrevented).toBe(true);
    expect(r.select).toHaveBeenCalledWith(body);
    expect(openMenu).toHaveBeenCalledWith('object', 300, 250);
  });

  it('on empty space opens the controls', () => {
    picked = null;
    const e = mouse('contextmenu', 300, 250);
    expect(e.defaultPrevented).toBe(true);
    expect(openMenu).toHaveBeenCalledWith('main', 300, 250);
    expect(r.select).not.toHaveBeenCalled();
  });

  it('on a card is left to the card', () => {
    const e = mouse('contextmenu', 300, 250, card.querySelector('button')!);
    expect(e.defaultPrevented).toBe(false);
    expect(openMenu).not.toHaveBeenCalled();
  });

  it('cancels an aim in progress', () => {
    mouse('contextmenu', 300, 250);
    expect(r.endAim).toHaveBeenCalled();
  });
});

describe('the wheel', () => {
  it('zooms toward the pointer, in for scrolling up and out for scrolling down', () => {
    const inn = wheel(-100);
    expect(inn.defaultPrevented).toBe(true);
    expect(r.zoomBy.mock.calls[0]![0]).toBeGreaterThan(1);
    expect(r.zoomBy.mock.calls[0]!.slice(1)).toEqual([300, 250]);
    wheel(100);
    expect(r.zoomBy.mock.calls[1]![0]).toBeLessThan(1);
  });

  it('zooms the same with Ctrl or ⌘ held, which is also how a trackpad pinch arrives', () => {
    wheel(-100, { ctrlKey: true });
    wheel(100, { metaKey: true });
    expect(r.zoomBy.mock.calls[0]![0]).toBeGreaterThan(1);
    expect(r.zoomBy.mock.calls[1]![0]).toBeLessThan(1);
  });

  it('zooms by more for a small trackpad pinch step than a mouse would, so a pinch is not sluggish', () => {
    wheel(-4);
    expect(r.zoomBy.mock.calls[0]![0]).toBeGreaterThan(1.04);
  });

  it('does not zoom over a card or a control', () => {
    const e = wheel(-100, {}, card.querySelector('button')!);
    expect(e.defaultPrevented).toBe(false);
    expect(r.zoomBy).not.toHaveBeenCalled();
  });

  it('is the new body’s speed in depth while one is being thrown', () => {
    tool = 'star';
    picked = null;
    pointer('pointerdown', 300, 250);
    pointer('pointermove', 340, 250);
    const e = wheel(100);
    expect(e.defaultPrevented).toBe(true);
    expect(r.addSpawnDepth).toHaveBeenCalledWith(5);
  });
});

describe('hover and Escape', () => {
  it('shows the pick cursor over a body, and not over a card', () => {
    pointer('pointermove', 300, 250, { buttons: 0 });
    expect(r.setHover).toHaveBeenLastCalledWith(body);
    expect(page.classList.contains('universe-pick')).toBe(true);
    pointer('pointermove', 300, 250, { buttons: 0 }, card);
    expect(r.setHover).toHaveBeenLastCalledWith(null);
    expect(page.classList.contains('universe-pick')).toBe(false);
  });

  it('shows the aim cursor while aiming', () => {
    aiming = 'aim';
    picked = null;
    pointer('pointermove', 300, 250, { buttons: 0 });
    expect(page.classList.contains('universe-aim')).toBe(true);
  });

  it('cancels an aim, else deselects, else does nothing', () => {
    const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    aiming = 'orbit';
    esc();
    expect(r.endAim).toHaveBeenCalled();
    aiming = false;
    selected = body;
    esc();
    expect(r.select).toHaveBeenCalledWith(null);
    r.select.mockClear();
    selected = null;
    esc();
    expect(r.select).not.toHaveBeenCalled();
  });

  it('leaves an Escape that was pressed inside one of the tab’s own controls to that control', () => {
    selected = body;
    card
      .querySelector('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(r.select).not.toHaveBeenCalled();
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(r.select).not.toHaveBeenCalled();
  });

  it('removes its listeners and classes on cleanup', () => {
    pointer('pointermove', 300, 250, { buttons: 0 });
    cleanup();
    expect(page.classList.contains('universe-pick')).toBe(false);
    r.click.mockClear();
    pointer('pointerdown', 300, 250);
    pointer('pointerup', 300, 250);
    expect(r.click).not.toHaveBeenCalled();
    cleanup = () => {};
  });
});
