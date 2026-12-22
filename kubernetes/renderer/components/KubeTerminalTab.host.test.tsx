// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKubeStore } from '../kube.store';
import { listKubeTabs, type KubeTab } from '../kubeTabs';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { isPinnedTabType } from '@host/renderer/testing/tabs';
import { activateForTest } from '@host/renderer/testing/activateForTest';
import { dropTabs } from '@host/renderer/tabs';
import { kubernetesRenderer } from '../index';
import { openKubeTerminal } from '../openKubeTool';
import { kubeClusterMenu } from '../clusterMenu';

activateForTest(kubernetesRenderer);

/** Close every Kubernetes tab a test opened, guards aside. */
function closeKubeTabs(): void {
  dropTabs(listKubeTabs().map(t => t.id));
}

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
        getLine: vi.fn(() => ({ translateToString: () => 'terminal buffer content' }))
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

// Mock bridge APIs
const streamListeners = new Set<(event: KubeStreamEvent) => void>();
const mockTerminalStatus = vi.fn();
const mockTerminalEnable = vi.fn();
const mockTerminalOpen = vi.fn();
const mockStreamWrite = vi.fn();
const mockStreamResize = vi.fn();
const mockStreamStop = vi.fn();

vi.mock('../kube.api', () => ({
  kubeApi: {
    terminalStatus: (...args: unknown[]) => mockTerminalStatus(...args),
    terminalEnable: (...args: unknown[]) => mockTerminalEnable(...args),
    terminalOpen: (...args: unknown[]) => mockTerminalOpen(...args),
    streamWrite: (...args: unknown[]) => mockStreamWrite(...args),
    streamResize: (...args: unknown[]) => mockStreamResize(...args),
    streamStop: (...args: unknown[]) => mockStreamStop(...args),
    onStreamEvent: (cb: (event: KubeStreamEvent) => void) => {
      streamListeners.add(cb);
      return () => {
        streamListeners.delete(cb);
      };
    }
  }
}));

vi.mock('@renderer/bridge/api', () => ({
  api: {
    file: {
      showSaveDialog: vi.fn(),
      write: vi.fn()
    }
  },
  invoke: vi.fn()
}));

const { KubeTerminalTab } = await import('./KubeTerminalTab');
const { useLauncherStore } = await import('@renderer/launcher/launcher.store');

beforeEach(() => {
  mockTermInstances.length = 0;
  streamListeners.clear();
  vi.clearAllMocks();

  mockStreamStop.mockResolvedValue(undefined);
  mockStreamWrite.mockResolvedValue(undefined);
  mockStreamResize.mockResolvedValue(undefined);
  mockTerminalEnable.mockResolvedValue(undefined);
  mockTerminalOpen.mockResolvedValue({ streamId: 's-default' });
  mockTerminalStatus.mockResolvedValue({ enabled: true });

  if (typeof ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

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
      },
      {
        id: 'c-prod',
        name: 'prod-cluster',
        kind: 'kubernetes',
        contextName: 'prod',
        serverUrl: 'https://prod.example.com',
        authKind: 'none',
        insecureSkipTlsVerify: false,
        credentialSource: 'sealed',
        readOnly: false,
        environment: 'production'
      }
    ],
    connections: {
      c1: { state: 'connected' }
    }
  });

  closeKubeTabs();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('KubeTerminalTab', () => {
  it('flow: off → enable → open', async () => {
    mockTerminalStatus
      .mockResolvedValueOnce({ enabled: false })
      .mockResolvedValueOnce({ enabled: true });
    mockTerminalEnable.mockResolvedValue(undefined);
    mockTerminalOpen.mockResolvedValue({ streamId: 's1' });

    const tab = {
      id: 'tab-1',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;

    render(<KubeTerminalTab tab={tab} isActive />);

    // Shows off screen with "Turn it on for this device"
    expect(await screen.findByText('Turn it on for this device')).toBeDefined();
    expect(mockTerminalOpen).not.toHaveBeenCalled();

    // Click enable
    await act(async () => {
      fireEvent.click(screen.getByText('Turn it on for this device'));
    });

    expect(mockTerminalEnable).toHaveBeenCalledWith({ id: 'c1', enabled: true });
    expect(mockTerminalOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', cols: 80, rows: 24 })
    );
  });

  it('refused shows the sentence', async () => {
    const reason =
      "A shell holds the cluster's credentials, so a read-only cluster cannot be held to read-only in one. Use the kubectl tab, which only runs commands that look.";
    mockTerminalStatus.mockResolvedValue({
      enabled: false,
      refused: reason
    });

    const tab = {
      id: 'tab-2',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;

    render(<KubeTerminalTab tab={tab} isActive />);

    expect(await screen.findByText(reason)).toBeDefined();
    expect(screen.getByText('Open kubectl tab')).toBeDefined();
    expect(mockTerminalOpen).not.toHaveBeenCalled();
  });

  it('production asks for the name before opening and sends it as confirm', async () => {
    mockTerminalStatus.mockResolvedValue({ enabled: true, production: true });
    mockTerminalOpen.mockResolvedValue({ streamId: 's-prod' });

    const tab = {
      id: 'tab-3',
      title: 'Terminal',
      kubeClusterId: 'c-prod',
      kubeTool: 'terminal'
    } as KubeTab;

    render(<KubeTerminalTab tab={tab} isActive />);

    expect(await screen.findByText(/Open a terminal on a production cluster/i)).toBeDefined();
    expect(mockTerminalOpen).not.toHaveBeenCalled();

    const input = screen.getByLabelText('Cluster name');
    const button = screen.getByRole('button', { name: 'Open terminal' }) as HTMLButtonElement;

    // Disabled when name does not match
    fireEvent.change(input, { target: { value: 'wrong-name' } });
    expect(button.disabled).toBe(true);

    // Enabled when name matches
    fireEvent.change(input, { target: { value: 'prod-cluster' } });
    expect(button.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(button);
    });

    expect(mockTerminalOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c-prod', confirm: 'prod-cluster' })
    );
  });

  it('under <StrictMode> exactly one shell stays open (count terminalOpen calls and streamStop calls)', async () => {
    let streamCount = 0;
    mockTerminalStatus.mockResolvedValue({ enabled: true });
    mockTerminalOpen.mockImplementation(async () => ({ streamId: `stream-${++streamCount}` }));
    mockStreamStop.mockResolvedValue(undefined);

    const tab = {
      id: 'tab-strict',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;

    render(
      <StrictMode>
        <KubeTerminalTab tab={tab} isActive />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 60));
    });

    // The first mount's status answer is dropped (the effect was cleaned up), so one shell is opened and none is left behind.
    expect(mockTerminalOpen).toHaveBeenCalledTimes(1);
    expect(mockStreamStop).not.toHaveBeenCalled();
  });

  it('unmount stops the stream', async () => {
    mockTerminalStatus.mockResolvedValue({ enabled: true });
    mockTerminalOpen.mockResolvedValue({ streamId: 'stream-unmount' });
    mockStreamStop.mockResolvedValue(undefined);

    const tab = {
      id: 'tab-unmount',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;

    const { unmount } = render(<KubeTerminalTab tab={tab} isActive />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });
    expect(mockTerminalOpen).toHaveBeenCalled();

    unmount();

    expect(mockStreamStop).toHaveBeenCalledWith('c1', 'stream-unmount');
  });

  it('runCommand is typed once after 400 ms of quiet and not before, and not twice under StrictMode', async () => {
    vi.useFakeTimers();
    let streamCount = 0;
    mockTerminalStatus.mockResolvedValue({ enabled: true });
    mockTerminalOpen.mockImplementation(async () => ({ streamId: `stream-${++streamCount}` }));

    const tabId = openKubeTerminal('c1', { run: 'kubectl get nodes' });
    const tab = listKubeTabs().find(t => t.id === tabId)!;

    render(
      <StrictMode>
        <KubeTerminalTab tab={tab} isActive />
      </StrictMode>
    );

    // Let open() complete and bind stream-1
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    // Not typed before any data arrives
    expect(mockStreamWrite).not.toHaveBeenCalled();

    // Data arrives for stream-1 (active stream)
    act(() => {
      for (const listener of streamListeners) {
        listener({ id: 'c1', streamId: 'stream-1', kind: 'data', data: 'bash-5.1$ ' });
      }
    });

    // 200 ms later: not yet 400 ms quiet
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(mockStreamWrite).not.toHaveBeenCalled();

    // Another burst of data arrives: resets quiet debounce
    act(() => {
      for (const listener of streamListeners) {
        listener({ id: 'c1', streamId: 'stream-1', kind: 'data', data: ' ' });
      }
    });

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(mockStreamWrite).not.toHaveBeenCalled();

    // 100 ms more (400 ms quiet reached after second burst)
    act(() => {
      vi.advanceTimersByTime(100);
    });

    // Typed exactly once with \r
    expect(mockStreamWrite).toHaveBeenCalledTimes(1);
    expect(mockStreamWrite).toHaveBeenCalledWith({
      id: 'c1',
      streamId: 'stream-1',
      data: 'kubectl get nodes\r'
    });

    // Argument is cleared from the tab
    const storedTab = listKubeTabs().find(t => t.id === tabId);
    expect(storedTab?.kubeToolArgs?.runCommand).toBeUndefined();

    // Further output does not type it again
    act(() => {
      for (const listener of streamListeners) {
        listener({ id: 'c1', streamId: 'stream-1', kind: 'data', data: 'more output' });
      }
      vi.advanceTimersByTime(500);
    });
    expect(mockStreamWrite).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('exit shows Restart', async () => {
    mockTerminalStatus.mockResolvedValue({ enabled: true });
    mockTerminalOpen.mockResolvedValue({ streamId: 'stream-exit' });

    const tab = {
      id: 'tab-exit',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;

    render(<KubeTerminalTab tab={tab} isActive />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    // Shell ends with exit code 1
    act(() => {
      for (const listener of streamListeners) {
        listener({ id: 'c1', streamId: 'stream-exit', kind: 'end', exitCode: 1 });
      }
    });

    expect(screen.getByText('The shell ended (exit code 1)')).toBeDefined();
    const restartBtn = screen.getByRole('button', { name: 'Restart' });
    expect(restartBtn).toBeDefined();

    mockTerminalOpen.mockClear();
    await act(async () => {
      fireEvent.click(restartBtn);
    });
    expect(mockTerminalOpen).toHaveBeenCalled();
  });

  it('the tab kind is pinned and not persisted', async () => {
    const { useTabsStore } = await import('@renderer/store/tabs.store');
    const { partitionTabsBySession } = await import('@renderer/store/tabs/tabs.session');
    const tabId = openKubeTerminal('c1');
    const tab = useTabsStore.getState().tabs.find(t => t.id === tabId)!;

    expect(isPinnedTabType(tab)).toBe(true);
    expect(partitionTabsBySession([tab]).size).toBe(0);
  });

  it('openKubeTerminal opens a new tab every call', () => {
    const id1 = openKubeTerminal('c1');
    const id2 = openKubeTerminal('c1', { run: 'kubectl get pods' });

    expect(id1).not.toBe(id2);

    const tabs = listKubeTabs();
    const tab1 = tabs.find(t => t.id === id1);
    const tab2 = tabs.find(t => t.id === id2);

    expect(tab1?.title).toBe('Terminal');
    expect(tab1?.kubeTool).toBe('terminal');

    expect(tab2?.title).toBe('Terminal');
    expect(tab2?.kubeToolArgs?.runCommand).toBe('kubectl get pods');
  });

  it('the cluster menu contains Terminal', () => {
    // 1. Home cluster menu
    const homeMenu = kubeClusterMenu('c1');
    const homeTerminalItem = homeMenu.find(item => 'label' in item && item.label === 'Terminal');
    expect(homeTerminalItem).toBeDefined();
  });

  it('asks a production cluster for its name even when the cluster store does not know the cluster yet', async () => {
    useKubeStore.setState({ clusters: [] });
    mockTerminalStatus.mockResolvedValue({ enabled: true, production: true });
    const tab = {
      id: 'tab-unknown',
      title: 'Terminal',
      kubeClusterId: 'c-not-loaded',
      kubeTool: 'terminal'
    } as KubeTab;
    render(<KubeTerminalTab tab={tab} isActive />);
    expect(await screen.findByText(/Open a terminal on a production cluster/i)).toBeDefined();
    expect(mockTerminalOpen).not.toHaveBeenCalled();
  });

  describe('focus', () => {
    const tab = {
      id: 'tab-focus',
      title: 'Terminal',
      kubeClusterId: 'c1',
      kubeTool: 'terminal'
    } as KubeTab;
    const termFocus = () => (mockTermInstances[0] as { focus: ReturnType<typeof vi.fn> }).focus;
    const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => useLauncherStore.setState({ open: false }));

    it('waits for the launcher to close before taking focus', async () => {
      useLauncherStore.setState({ open: true });
      render(<KubeTerminalTab tab={tab} isActive />);
      await settle();
      expect(mockTerminalOpen).toHaveBeenCalled();
      expect(termFocus()).not.toHaveBeenCalled();

      act(() => useLauncherStore.setState({ open: false }));
      await settle();
      expect(termFocus()).toHaveBeenCalledTimes(1);
    });

    it('does not take focus when its shell becomes ready behind another tab', async () => {
      render(<KubeTerminalTab tab={tab} isActive={false} />);
      await settle();
      expect(mockTerminalOpen).toHaveBeenCalled();
      expect(termFocus()).not.toHaveBeenCalled();
    });

    it('takes focus when its shell becomes ready in front', async () => {
      let answer = (_: { streamId: string }) => {};
      mockTerminalOpen.mockReturnValue(new Promise(resolve => (answer = resolve)));
      render(<KubeTerminalTab tab={tab} isActive />);
      await settle();
      termFocus().mockClear();
      answer({ streamId: 's-late' });
      await settle();
      expect(termFocus()).toHaveBeenCalled();
    });
  });
});
