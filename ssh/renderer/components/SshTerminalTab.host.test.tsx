// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SshPortMessage } from '@ext/ssh/shared/types';
import type * as HostTabs from '@host/renderer/tabs';
import type { SshTab } from '../sshTabs';

interface MockTerm {
  cols: number;
  rows: number;
  focus: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
  clearTextureAtlas: ReturnType<typeof vi.fn>;
  options: Record<string, unknown>;
  onBinaryCb?: (data: string) => void;
  onTitleCb?: (title: string) => void;
}

// Mock xterm and its addons
const mockTermInstances: MockTerm[] = [];
const fitCalls = { count: 0 };
vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    cols = 80;
    rows = 24;
    loadAddon = vi.fn();
    open = vi.fn();
    reset = vi.fn();
    write = vi.fn();
    paste = vi.fn();
    focus = vi.fn();
    dispose = vi.fn();
    clearTextureAtlas = vi.fn();
    attachCustomKeyEventHandler = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onBinary = vi.fn((cb: (data: string) => void) => {
      this.onBinaryCb = cb;
      return { dispose: vi.fn() };
    });
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onBell = vi.fn(() => ({ dispose: vi.fn() }));
    onTitleChange = vi.fn((cb: (title: string) => void) => {
      this.onTitleCb = cb;
      return { dispose: vi.fn() };
    });
    onBinaryCb?: (data: string) => void;
    onTitleCb?: (title: string) => void;
    unicode = { activeVersion: '11' };
    modes = { applicationCursorKeysMode: false, mouseTrackingMode: 'none' };
    buffer = {
      active: {
        type: 'normal' as const,
        cursorX: 0,
        cursorY: 0,
        viewportY: 0,
        baseY: 0,
        length: 1,
        getLine: vi.fn(() => ({
          isWrapped: false,
          length: 0,
          getCell: () => undefined,
          translateToString: () => ''
        }))
      }
    };
    options: Record<string, unknown> = { theme: {}, scrollback: 5000 };
    hasSelection = vi.fn(() => false);
    getSelection = vi.fn(() => '');
    clearSelection = vi.fn();

    constructor() {
      mockTermInstances.push(this);
    }
  }

  return { Terminal: MockTerminal };
});

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn(() => {
      fitCalls.count++;
    });
  }
}));

vi.mock('@xterm/addon-unicode11', () => ({
  Unicode11Addon: class {}
}));

vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    clearDecorations = vi.fn();
  }
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {}
}));

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss = vi.fn();
    dispose = vi.fn();
  }
}));

// One ref for every render, as the real hook keeps it: a new one would make a new terminal.
const statusRef = { current: { state: 'ready' } };
const mockPost = vi.fn();
const mockRestart = vi.fn();
let capturedOnMessage: ((msg: SshPortMessage, port: MessagePort) => void) | undefined;

vi.mock('../useSshSession', () => ({
  isSessionEnded: () => false,
  useSshSession: (opts: { onMessage?: (msg: SshPortMessage, port: MessagePort) => void }) => {
    capturedOnMessage = opts.onMessage;
    return {
      status: { state: 'ready' },
      statusRef,
      prompts: [],
      post: mockPost,
      answer: vi.fn(),
      start: vi.fn(() => Promise.resolve()),
      restart: mockRestart
    };
  }
}));

const mockRenameTab = vi.fn();
vi.mock('@host/renderer/tabs', async importOriginal => {
  const actual = await importOriginal<typeof HostTabs>();
  return {
    ...actual,
    renameTab: (...args: unknown[]) => mockRenameTab(...args)
  };
});

const { default: SshTerminalTab } = await import('./SshTerminalTab');
const { useLauncherStore } = await import('@renderer/launcher/launcher.store');
const { SETTINGS_DEFAULTS, useSettingsStore } = await import('@renderer/settings/settings.store');

const tab = { id: 'ssh-1', title: 'Terminal', sshHostId: 'h1' } as unknown as SshTab;
const termFocus = () => mockTermInstances[0].focus;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

beforeEach(() => {
  vi.useFakeTimers();
  mockTermInstances.length = 0;
  fitCalls.count = 0;
  mockPost.mockReset();
  mockRestart.mockReset();
  mockRenameTab.mockReset();
  capturedOnMessage = undefined;
  useSettingsStore.setState(SETTINGS_DEFAULTS);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useLauncherStore.setState({ open: false });
});

it('takes focus when it comes to the front', async () => {
  render(<SshTerminalTab tab={tab} isActive />);
  await settle();
  expect(termFocus()).toHaveBeenCalledTimes(1);
});

it('waits for the launcher to close before taking focus', async () => {
  useLauncherStore.setState({ open: true });
  render(<SshTerminalTab tab={tab} isActive />);
  await settle();
  expect(termFocus()).not.toHaveBeenCalled();

  act(() => useLauncherStore.setState({ open: false }));
  await settle();
  expect(termFocus()).toHaveBeenCalledTimes(1);
});

describe('SshTerminalTab behavior', () => {
  it('only applies terminal settings that actually changed', async () => {
    render(<SshTerminalTab tab={tab} isActive />);
    await settle();
    const fitsBefore = fitCalls.count;
    mockPost.mockClear();

    // Unrelated setting: no refit, no scrollback IPC
    act(() => useSettingsStore.getState().setSetting('editorMinimap', 'on'));
    await settle();
    expect(fitCalls.count).toBe(fitsBefore);
    expect(mockPost).not.toHaveBeenCalled();

    // Click-to-move-cursor setting updates altClickMovesCursor without refit
    act(() => useSettingsStore.getState().setSetting('terminalClickToMoveCursor', 'off'));
    expect(mockTermInstances[0].options.altClickMovesCursor).toBe(false);
    act(() => useSettingsStore.getState().setSetting('terminalClickToMoveCursor', 'alt'));
    expect(mockTermInstances[0].options.altClickMovesCursor).toBe(true);

    // Font size setting triggers refit
    // Give container non-zero size so refit calls fit.fit()
    const inner = screen.getByTestId('ssh-terminal').firstElementChild as HTMLElement;
    Object.defineProperty(inner, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 300, configurable: true });
    act(() => useSettingsStore.getState().setSetting('terminalFontSize', '16'));
    await settle();
    expect(mockTermInstances[0].options.fontSize).toBe(16);
    expect(fitCalls.count).toBeGreaterThan(fitsBefore);
  });

  it('does not double-append shell title suffix when mounted with a reloaded tab title', async () => {
    const reloadedTab = {
      id: 'ssh-2',
      title: 'Terminal 2 · ~/old',
      sshHostId: 'h1'
    } as unknown as SshTab;
    render(<SshTerminalTab tab={reloadedTab} isActive />);
    await settle();

    act(() => {
      mockTermInstances[0].onTitleCb?.('ada@web01: ~/new');
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    expect(mockRenameTab).toHaveBeenCalledWith('ssh-2', 'Terminal 2 · ~/new');
  });

  it('forwards binary input from xterm onBinary with binary: true when ready', async () => {
    render(<SshTerminalTab tab={tab} isActive />);
    await settle();
    mockPost.mockClear();

    act(() => {
      mockTermInstances[0].onBinaryCb?.('\x1b[M \x90\xa0');
    });
    expect(mockPost).toHaveBeenCalledWith({
      t: 'input',
      data: '\x1b[M \x90\xa0',
      binary: true
    });
  });

  it('clears the logging banner when restarting the session', async () => {
    render(<SshTerminalTab tab={tab} isActive />);
    await settle();

    act(() => {
      capturedOnMessage?.({ t: 'log-state', path: '/tmp/session.log' }, {} as MessagePort);
    });
    expect(screen.getByText('Logging to /tmp/session.log')).toBeDefined();

    fireEvent.contextMenu(screen.getByTestId('ssh-terminal'));
    fireEvent.click(screen.getByText('Restart session'));
    expect(mockRestart).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Logging to /tmp/session.log')).toBeNull();
  });
});
