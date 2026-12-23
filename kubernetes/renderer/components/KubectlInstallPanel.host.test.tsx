// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ok = <T,>(data: T) => Promise.resolve({ success: true, data });
(globalThis as unknown as { window: Record<string, unknown> }).window.electron = {
  connection: {},
  sync: {
    loadTabs: () => ok(null),
    saveTabs: () => ok(undefined),
    loadTempOutput: () => ok(null),
    saveTempOutput: () => ok(undefined)
  },
  query: { releaseSession: () => ok(undefined) }
};

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: {
      loadTabs: () => Promise.resolve({ success: true, data: null }),
      saveTabs: () => Promise.resolve({ success: true }),
      loadTempOutput: () => Promise.resolve({ success: true, data: null }),
      saveTempOutput: () => Promise.resolve({ success: true })
    }
  },
  invoke: vi.fn()
}));

const mockInstallOptions = vi.fn();
const mockInstall = vi.fn();
const mockInstallCancel = vi.fn();
const streamListeners = new Set<(event: KubeStreamEvent) => void>();

vi.mock('../kube.api', () => ({
  kubeApi: {
    kubectlInstallOptions: () => mockInstallOptions(),
    kubectlInstall: () => mockInstall(),
    kubectlInstallCancel: (req: unknown) => mockInstallCancel(req),
    onStreamEvent: (cb: (event: KubeStreamEvent) => void) => {
      streamListeners.add(cb);
      return () => {
        streamListeners.delete(cb);
      };
    }
  }
}));

const mockOpenKubeTerminal = vi.fn();
vi.mock('../openKubeTool', () => ({
  openKubeTerminal: (...args: unknown[]) => mockOpenKubeTerminal(...args)
}));

import { useKubeStore } from '../kube.store';
import type { KubeStreamEvent, KubectlInstallOptions } from '@ext/kubernetes/shared/types';
import { KubectlInstallPanel } from './KubectlInstallPanel';

const sampleOptions: KubectlInstallOptions = {
  platform: 'linux',
  arch: 'amd64',
  supported: true,
  commands: [
    {
      id: 'curl-user',
      label: 'Download to ~/.local/bin',
      shell: 'bash',
      command: 'mkdir -p ~/.local/bin && curl -fLo ~/.local/bin/kubectl https://dl.k8s.io/...',
      needsAdmin: false
    },
    {
      id: 'apt',
      label: 'Ubuntu / Debian (apt)',
      shell: 'bash',
      command: 'sudo apt-get install -y kubectl',
      needsAdmin: true,
      note: 'Needs official apt repo configured'
    }
  ]
};

describe('KubectlInstallPanel', () => {
  let mockWriteText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    streamListeners.clear();
    mockInstallOptions.mockResolvedValue(sampleOptions);
    mockInstall.mockResolvedValue({ streamId: 'stream-1' });
    mockInstallCancel.mockResolvedValue(undefined);

    useKubeStore.setState({
      clusters: [
        {
          id: 'c1',
          name: 'minikube',
          kind: 'kubernetes',
          contextName: 'minikube',
          serverUrl: 'https://127.0.0.1:8443',
          authKind: 'token',
          insecureSkipTlsVerify: false,
          credentialSource: 'sealed',
          readOnly: false
        }
      ]
    });

    mockWriteText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: mockWriteText
      },
      configurable: true,
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('options render the OS commands', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(await screen.findByText('Or install it yourself')).toBeDefined();
    expect(screen.getByText('Download to ~/.local/bin')).toBeDefined();
    expect(screen.getByText('Ubuntu / Debian (apt)')).toBeDefined();
    expect(screen.getByText('needs sudo')).toBeDefined();
    expect(screen.getByText('Needs official apt repo configured')).toBeDefined();
    expect(
      screen.getByText(
        'Run in terminal opens a terminal on this cluster and types the command for you; you press nothing else, and a command that needs sudo asks for your password in that terminal.'
      )
    ).toBeDefined();
    expect(screen.getByText('Download and install kubectl')).toBeDefined();
  });

  it('renders app-managed kubectl info if managed is present', async () => {
    mockInstallOptions.mockResolvedValue({
      ...sampleOptions,
      managed: { version: 'v1.31.2', path: '/opt/darang/kubectl' }
    });

    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(await screen.findByText(/App-managed kubectl v1\.31\.2/)).toBeDefined();
    expect(screen.getByText('/opt/darang/kubectl')).toBeDefined();
  });

  it('Copy writes the exact command', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(await screen.findByText('Download to ~/.local/bin')).toBeDefined();

    const copyButtons = screen.getAllByRole('button', { name: 'Copy' });
    await act(async () => {
      fireEvent.click(copyButtons[0]);
    });

    expect(mockWriteText).toHaveBeenCalledWith(
      'mkdir -p ~/.local/bin && curl -fLo ~/.local/bin/kubectl https://dl.k8s.io/...'
    );
    expect(screen.getByRole('button', { name: 'Copied' })).toBeDefined();
  });

  it('Run in terminal calls openKubeTerminal with the command', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(await screen.findByText('Download to ~/.local/bin')).toBeDefined();

    const runButtons = screen.getAllByRole('button', { name: 'Run in terminal' });
    await act(async () => {
      fireEvent.click(runButtons[0]);
    });

    expect(mockOpenKubeTerminal).toHaveBeenCalledWith('c1', {
      run: 'mkdir -p ~/.local/bin && curl -fLo ~/.local/bin/kubectl https://dl.k8s.io/...'
    });
  });

  it('progress frames move the bar and frames with another streamId are ignored', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    expect(mockInstall).toHaveBeenCalledTimes(1);

    // Frame from another stream should be ignored
    await act(async () => {
      for (const cb of streamListeners) {
        cb({
          id: '',
          streamId: 'other-stream',
          kind: 'data',
          data: JSON.stringify({ phase: 'download', received: 99, total: 100 })
        });
      }
    });

    const progressbar = screen.getByRole('progressbar');
    expect(progressbar.getAttribute('aria-valuenow')).toBeNull();

    // Frame from matching stream
    await act(async () => {
      for (const cb of streamListeners) {
        cb({
          id: '',
          streamId: 'stream-1',
          kind: 'data',
          data: JSON.stringify({ phase: 'download', received: 45, total: 100 })
        });
      }
    });

    expect(progressbar.getAttribute('aria-valuenow')).toBe('45');
    expect(screen.getByText('download')).toBeDefined();
  });

  it('failure shows the reason and Retry', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    await act(async () => {
      for (const cb of streamListeners) {
        cb({
          id: '',
          streamId: 'stream-1',
          kind: 'end',
          reason: 'Checksum did not match'
        });
      }
    });

    expect(screen.getByText('Checksum did not match')).toBeDefined();
    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    expect(retryBtn).toBeDefined();

    // Clicking retry starts installation again
    await act(async () => {
      fireEvent.click(retryBtn);
    });
    expect(mockInstall).toHaveBeenCalledTimes(2);
  });

  it('keeps frames that arrive before the answer that carries the stream id', async () => {
    const onInstalled = vi.fn();
    render(<KubectlInstallPanel clusterId="c1" onInstalled={onInstalled} />);
    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });
    // The main process fails the install at once: the end frame is delivered before `kubectlInstall` resolves.
    mockInstall.mockImplementationOnce(async () => {
      for (const cb of streamListeners) {
        cb({ id: '', streamId: 'stream-early', kind: 'end', reason: 'Could not reach dl.k8s.io' });
        cb({ id: '', streamId: 'someone-else', kind: 'end', reason: 'not mine' });
      }
      return { streamId: 'stream-early' };
    });
    await act(async () => {
      fireEvent.click(downloadBtn);
    });
    expect(screen.getByText('Could not reach dl.k8s.io')).toBeDefined();
    expect(screen.queryByText('not mine')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
    expect(onInstalled).not.toHaveBeenCalled();
  });

  it('success calls onInstalled', async () => {
    const onInstalled = vi.fn();
    render(<KubectlInstallPanel clusterId="c1" onInstalled={onInstalled} />);

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    await act(async () => {
      for (const cb of streamListeners) {
        cb({
          id: '',
          streamId: 'stream-1',
          kind: 'end'
        });
      }
    });

    expect(onInstalled).toHaveBeenCalledTimes(1);
  });

  it('Cancel calls kubectlInstallCancel', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    expect(mockInstallCancel).toHaveBeenCalledWith({ streamId: 'stream-1' });
  });

  it('unsupported shows the reason and still lists commands', async () => {
    mockInstallOptions.mockResolvedValue({
      platform: 'win32',
      arch: 'arm64',
      supported: false,
      unsupportedReason: 'kubectl download is not supported on win32 (arm64).',
      commands: sampleOptions.commands
    });

    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(
      await screen.findByText('kubectl download is not supported on win32 (arm64).')
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Download and install kubectl' })).toBeNull();
    expect(screen.getByText('Or install it yourself')).toBeDefined();
    expect(screen.getByText('Download to ~/.local/bin')).toBeDefined();
  });

  it('the read-only cluster disables Run in terminal', async () => {
    useKubeStore.setState({
      clusters: [
        {
          id: 'c1',
          name: 'prod',
          kind: 'kubernetes',
          contextName: 'prod',
          serverUrl: 'https://127.0.0.1:8443',
          authKind: 'token',
          insecureSkipTlsVerify: false,
          credentialSource: 'sealed',
          readOnly: true
        }
      ]
    });

    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    expect(await screen.findByText('Download to ~/.local/bin')).toBeDefined();

    const runButtons = screen.getAllByRole('button', { name: 'Run in terminal' });
    expect((runButtons[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('under <StrictMode> a click starts exactly one install', async () => {
    render(
      <StrictMode>
        <KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />
      </StrictMode>
    );

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    expect(mockInstall).toHaveBeenCalledTimes(1);
  });

  it('unmount mid-install cancels', async () => {
    const { unmount } = render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download and install kubectl'
    });

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    expect(mockInstall).toHaveBeenCalledTimes(1);

    await act(async () => {
      unmount();
    });

    expect(mockInstallCancel).toHaveBeenCalledWith({ streamId: 'stream-1' });
  });

  it('cancels an install that started after the panel had gone away', async () => {
    let finish: (value: { streamId: string }) => void = () => undefined;
    mockInstall.mockImplementationOnce(
      () => new Promise<{ streamId: string }>(resolve => (finish = resolve))
    );
    const { unmount } = render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);
    const downloadBtn = await screen.findByRole('button', { name: 'Download and install kubectl' });
    await act(async () => {
      fireEvent.click(downloadBtn);
    });
    unmount();
    await act(async () => {
      finish({ streamId: 'late-stream' });
    });
    expect(mockInstallCancel).toHaveBeenCalledWith({ streamId: 'late-stream' });
  });

  it('shows the error of a cancel that failed, beside the progress', async () => {
    render(<KubectlInstallPanel clusterId="c1" onInstalled={vi.fn()} />);
    const downloadBtn = await screen.findByRole('button', { name: 'Download and install kubectl' });
    await act(async () => {
      fireEvent.click(downloadBtn);
    });
    mockInstallCancel.mockRejectedValueOnce(new Error('could not cancel'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(screen.getByText('could not cancel')).toBeTruthy();
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });
});
