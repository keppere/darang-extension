// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';

// Mock xterm and its addons
const mockTermInstances: unknown[] = [];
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
    attachCustomKeyEventHandler = vi.fn();
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    onTitleChange = vi.fn(() => ({ dispose: vi.fn() }));
    unicode = { activeVersion: '11' };
    buffer = {
      active: {
        length: 1,
        getLine: vi.fn(() => ({ translateToString: () => '' }))
      }
    };
    options = { theme: {} };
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
    fit = vi.fn();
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

const mockExecStart = vi.fn();
vi.mock('../kube.api', () => ({
  kubeApi: {
    object: () => Promise.resolve('{"spec":{"containers":[{"name":"web"}]}}'),
    execStart: (...args: unknown[]) => mockExecStart(...args),
    streamStop: () => Promise.resolve(),
    streamResize: () => Promise.resolve(),
    onStreamEvent: () => () => {}
  }
}));

const { KubeShellTab } = await import('./KubeShellTab');
const { useLauncherStore } = await import('@renderer/launcher/launcher.store');

const tab = {
  id: 'shell-1',
  title: 'web',
  kubeClusterId: 'c1',
  kubeContainer: 'web',
  kubeObject: { kind: 'Pod', namespace: 'default', name: 'web-0' }
} as unknown as KubeTab;
const termFocus = () => (mockTermInstances[0] as { focus: ReturnType<typeof vi.fn> }).focus;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

beforeEach(() => {
  vi.useFakeTimers();
  mockTermInstances.length = 0;
  mockExecStart.mockReset().mockResolvedValue({ streamId: 's1' });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  useKubeStore.setState({
    clusters: [
      {
        id: 'c1',
        name: 'dev-cluster',
        kind: 'kubernetes',
        contextName: 'dev',
        serverUrl: 'https://dev.example.com',
        authKind: 'none',
        insecureSkipTlsVerify: false,
        credentialSource: 'sealed',
        readOnly: false,
        environment: 'development'
      }
    ]
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useLauncherStore.setState({ open: false });
});

it('waits for the launcher to close before taking focus', async () => {
  useLauncherStore.setState({ open: true });
  render(<KubeShellTab tab={tab} isActive />);
  await settle();
  expect(mockExecStart).toHaveBeenCalled();
  expect(termFocus()).not.toHaveBeenCalled();

  act(() => useLauncherStore.setState({ open: false }));
  await settle();
  expect(termFocus()).toHaveBeenCalledTimes(1);
});

it('does not take focus when its shell becomes ready behind another tab', async () => {
  render(<KubeShellTab tab={tab} isActive={false} />);
  await settle();
  expect(mockExecStart).toHaveBeenCalled();
  expect(termFocus()).not.toHaveBeenCalled();
});

it('takes focus when its shell becomes ready in front', async () => {
  let answer = (_: { streamId: string }) => {};
  mockExecStart.mockReturnValue(new Promise(resolve => (answer = resolve)));
  render(<KubeShellTab tab={tab} isActive />);
  await settle();
  termFocus().mockClear();
  answer({ streamId: 's-late' });
  // Once for the shell to become ready, once for the frame that focuses it.
  await settle();
  await settle();
  expect(termFocus()).toHaveBeenCalledTimes(1);
});
