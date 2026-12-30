// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Bodies from './bodies';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

interface FakeRunner {
  setRunning: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  resize: ReturnType<typeof vi.fn>;
  setHover: ReturnType<typeof vi.fn>;
  setColors: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  rebuild: ReturnType<typeof vi.fn>;
  resetCamera: ReturnType<typeof vi.fn>;
  beginAim: ReturnType<typeof vi.fn>;
  editKind: ReturnType<typeof vi.fn>;
  removeSelected: ReturnType<typeof vi.fn>;
  reverseSelected: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  controls: Record<string, unknown>;
  overlay: Record<string, unknown>;
  sim: unknown;
}

const runners: FakeRunner[] = [];
let pointerHooks: { openMenu: (kind: 'main' | 'object', x: number, y: number) => void } | null =
  null;
const planet = {
  id: 4,
  kind: 'planet',
  m: 12,
  x: 0,
  y: 0,
  z: 0,
  vx: 1,
  vy: 0,
  vz: 0,
  r: 3,
  name: 'Earth',
  dead: false,
  heat: 0
};

vi.mock('./runner', () => ({
  createRunner: () => {
    const runner: FakeRunner = {
      setRunning: vi.fn(),
      destroy: vi.fn(),
      resize: vi.fn(),
      setHover: vi.fn(),
      setColors: vi.fn(),
      set: vi.fn(),
      rebuild: vi.fn(),
      resetCamera: vi.fn(),
      beginAim: vi.fn(),
      editKind: vi.fn(),
      removeSelected: vi.fn(),
      reverseSelected: vi.fn(),
      subscribe: vi.fn(() => () => {}),
      controls: {
        paused: false,
        speed: 1,
        tool: 'none',
        scene: 'drift',
        inflow: true,
        trails: true,
        names: true,
        near: 0,
        far: 2100
      },
      overlay: { selected: planet, hover: null, aim: false, spawn: null, prediction: null },
      sim: null
    };
    runners.push(runner);
    return runner;
  }
}));

vi.mock('./bodies', async importOriginal => ({
  ...(await importOriginal<typeof Bodies>()),
  describe: (_sim: unknown, b: { name: string }) => [`about ${b.name}`]
}));

vi.mock('./camera', () => ({
  project: () => ({ x: 0, y: 0, s: 1, k: 1, depth: 0, dist: 480, front: true })
}));

vi.mock('./pointer', () => ({
  attachUniversePointer: (_pane: HTMLElement, _runner: unknown, hooks: typeof pointerHooks) => {
    pointerHooks = hooks;
    return () => {
      pointerHooks = null;
    };
  }
}));

const hostUiState = vi.hoisted(() => {
  let state = {
    computedTheme: 'dark-dimmed' as 'dark-dimmed' | 'light',
    showConnectionDialog: false,
    dialogsCount: 0
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
      listeners.forEach(l => l());
    },
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }
  };
});

vi.mock('@host/renderer/uiState', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useThemeMode: () =>
      useSyncExternalStore(hostUiState.subscribe, () => hostUiState.get().computedTheme),
    useIsModalOpen: () =>
      useSyncExternalStore(
        hostUiState.subscribe,
        () => hostUiState.get().dialogsCount > 0 || hostUiState.get().showConnectionDialog
      )
  };
});

import { UniverseTab } from './UniverseTab';

let reduce = false;
let active = true;

beforeEach(() => {
  runners.length = 0;
  pointerHooks = null;
  reduce = false;
  active = true;
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduce') ? reduce : false,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  hostUiState.set({
    showConnectionDialog: false,
    computedTheme: 'dark-dimmed',
    dialogsCount: 0
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const last = (): FakeRunner => runners[runners.length - 1]!;
const lastRunning = () => last().setRunning.mock.calls.at(-1)?.[0];

describe('UniverseTab', () => {
  it('draws two hidden, click-through canvases and runs the universe', () => {
    const { container } = render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    const main = container.querySelector('canvas[data-universe]');
    const overlay = container.querySelector('canvas[data-universe-overlay]');
    for (const c of [main, overlay]) {
      expect(c).not.toBeNull();
      expect(c?.getAttribute('aria-hidden')).toBe('true');
      expect(c?.className).toContain('pointer-events-none');
    }
    expect(lastRunning()).toBe(true);
  });

  it('stays still while it is not the tab in front, takes no clicks, and moves again when it returns', () => {
    active = false;
    const { rerender } = render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    expect(lastRunning()).toBe(false);
    expect(pointerHooks).toBeNull();
    rerender(<UniverseTab tabId="u1" isActive payload={{}} />);
    expect(lastRunning()).toBe(true);
    expect(pointerHooks).not.toBeNull();
    rerender(<UniverseTab tabId="u1" isActive={false} payload={{}} />);
    expect(lastRunning()).toBe(false);
    expect(pointerHooks).toBeNull();
  });

  it('closes an open menu when the tab is left', () => {
    const { rerender } = render(<UniverseTab tabId="u1" isActive payload={{}} />);
    act(() => pointerHooks!.openMenu('main', 50, 60));
    expect(screen.getByRole('dialog', { name: 'Universe controls' })).toBeTruthy();
    rerender(<UniverseTab tabId="u1" isActive={false} payload={{}} />);
    expect(screen.queryByRole('dialog', { name: 'Universe controls' })).toBeNull();
  });

  it('stops moving under a dialog and moves again when it closes', () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    act(() => {
      hostUiState.set({ showConnectionDialog: true });
    });
    expect(lastRunning()).toBe(false);
    act(() => {
      hostUiState.set({ showConnectionDialog: false });
    });
    expect(lastRunning()).toBe(true);
    act(() => {
      hostUiState.set({ dialogsCount: 1 });
    });
    expect(lastRunning()).toBe(false);
  });

  it('starts paused when the system asks for reduced motion, and can still be looked at and edited', () => {
    reduce = true;
    render(<UniverseTab tabId="u1" isActive payload={{}} />);
    expect(last().set).toHaveBeenCalledWith('paused', true);
    expect(pointerHooks).not.toBeNull();
  });

  it('stops moving when the window is hidden', () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastRunning()).toBe(false);
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastRunning()).toBe(true);
  });

  it('destroys its runner on unmount, and a StrictMode double mount leaves exactly one live runner', () => {
    const { unmount } = render(
      <StrictMode>
        <UniverseTab tabId="u1" isActive={active} payload={{}} />
      </StrictMode>
    );
    expect(runners.filter(r => r.destroy.mock.calls.length === 0)).toHaveLength(1);
    unmount();
    expect(runners.every(r => r.destroy.mock.calls.length === 1)).toBe(true);
  });

  it('reads the colours again after a theme change, and exposes the test hook while it runs', async () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    const w = window as unknown as {
      e2eUniverse?: { bodies: () => unknown[]; count: () => number };
    };
    expect(w.e2eUniverse).toBeDefined();
    expect(w.e2eUniverse?.bodies()).toEqual([]);
    act(() => {
      hostUiState.set({ computedTheme: 'light' });
    });
    await act(async () => {
      await new Promise(r => requestAnimationFrame(() => r(null)));
    });
    expect(last().setColors).toHaveBeenCalled();
    cleanup();
    expect(w.e2eUniverse).toBeUndefined();
  });
});

describe('the menus', () => {
  it('opens the controls for a right-click on empty space, and Escape closes them', () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    act(() => pointerHooks!.openMenu('main', 50, 60));
    expect(screen.getByRole('dialog', { name: 'Universe controls' })).toBeTruthy();
    expect(screen.getByText('Pause')).toBeTruthy();
    expect(screen.getByText('New universe')).toBeTruthy();
    expect(screen.getByText('Reset camera')).toBeTruthy();
    fireEvent.click(screen.getByText('Pause'));
    expect(last().set).toHaveBeenCalledWith('paused', true);
    fireEvent.click(screen.getByText('New universe'));
    expect(last().rebuild).toHaveBeenCalled();
    act(() => pointerHooks!.openMenu('main', 50, 60));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByRole('dialog', { name: 'Universe controls' })).toBeNull();
  });

  it('opens the body’s own menu for a right-click on a body, with the way to aim or orbit it', () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    act(() => pointerHooks!.openMenu('object', 50, 60));
    const menu = screen.getByRole('dialog', { name: /Edit Earth/ });
    expect(menu).toBeTruthy();
    expect(screen.getByText('Aim at another object…')).toBeTruthy();
    fireEvent.click(screen.getByText('Orbit another object…'));
    expect(last().beginAim).toHaveBeenCalledWith('orbit');
    expect(screen.queryByRole('dialog', { name: /Edit Earth/ })).toBeNull();
    act(() => pointerHooks!.openMenu('object', 50, 60));
    fireEvent.click(screen.getByText('Reverse'));
    expect(last().reverseSelected).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Remove object'));
    expect(last().removeSelected).toHaveBeenCalled();
  });

  it('closes a menu on a press outside it', () => {
    render(<UniverseTab tabId="u1" isActive={active} payload={{}} />);
    act(() => pointerHooks!.openMenu('main', 50, 60));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Universe controls' })).toBeNull();
  });

  it('stays open when an option of one of its dropdowns is pressed (the list is portaled outside the panel)', () => {
    render(<UniverseTab tabId="u1" isActive payload={{}} />);
    act(() => pointerHooks!.openMenu('main', 50, 60));
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    list.appendChild(option);
    document.body.appendChild(list);
    fireEvent.pointerDown(option);
    expect(screen.getByRole('dialog', { name: 'Universe controls' })).toBeTruthy();
    list.remove();
  });
});

describe('what lies over the sky', () => {
  const mount = () => {
    const view = render(<UniverseTab tabId="u1" isActive payload={{}} />);
    last().sim = { bodies: [], view: { zoom: 1 }, p: { width: 100, height: 100 } };
    view.rerender(<UniverseTab tabId="u1" isActive payload={{}} />);
    return view;
  };
  const openAndClose = () => {
    act(() => pointerHooks!.openMenu('main', 5, 5));
    fireEvent.pointerDown(document.body);
  };

  it('has a tooltip for a body under the pointer, but not for the selected one or under a menu', () => {
    mount();
    last().overlay.hover = planet;
    openAndClose();
    expect(screen.queryByRole('tooltip')).toBeNull();
    last().overlay.hover = { ...planet, id: 5, name: 'Mars' };
    openAndClose();
    expect(screen.getByRole('tooltip').textContent).toBe('about Mars');
    act(() => pointerHooks!.openMenu('object', 5, 5));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('lays the hint and the selected body’s card out in one row, and hides both under a menu', () => {
    const { container } = mount();
    const footer = container.querySelector('[data-universe-footer]')!;
    expect(footer.textContent).toMatch(/Click an object.*Space pauses.*Earth · Planet/s);
    expect(footer.classList.contains('hidden')).toBe(false);
    act(() => pointerHooks!.openMenu('object', 5, 5));
    expect(footer.classList.contains('hidden')).toBe(true);
  });

  it('lets go of the body under the pointer when the pane changes size', () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
    mount();
    last().setHover.mockClear();
    act(() => resized());
    expect(last().setHover).toHaveBeenCalledWith(null);
  });

  it('keeps an open menu inside a window that gets smaller', () => {
    mount();
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(290);
    act(() => pointerHooks!.openMenu('main', 700, 20));
    const menu = screen.getByRole('dialog', { name: 'Universe controls' });
    vi.stubGlobal('innerWidth', 600);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(menu.style.left).toBe('302px');
  });
});

describe('a menu near the bottom', () => {
  it('stays above the status bar: inside the pane, not only inside the window', () => {
    const { container } = render(<UniverseTab tabId="u1" isActive payload={{}} />);
    const pane = container.querySelector('[data-universe-tab]')!;
    pane.getBoundingClientRect = () => ({ top: 40, bottom: 570 }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    act(() => pointerHooks!.openMenu('object', 5, 500));
    const menu = screen.getByRole('dialog');
    expect(menu.style.top).toBe('262px');
    expect(menu.style.maxHeight).toBe('514px');
  });
});

describe('with the keyboard', () => {
  it('takes the focus, opens the controls with Shift+F10, and gets the focus back when they close', () => {
    render(<UniverseTab tabId="u1" isActive payload={{}} />);
    const pane = screen.getByRole('region', { name: 'Universe' });
    pane.focus();
    expect(document.activeElement).toBe(pane);
    fireEvent.keyDown(pane, { key: 'F10', shiftKey: true });
    const menu = screen.getByRole('dialog', { name: 'Universe controls' });
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(pane);
  });
});
