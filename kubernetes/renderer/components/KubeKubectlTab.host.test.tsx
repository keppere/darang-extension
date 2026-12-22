// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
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
    sync: {
      loadTabs: () => Promise.resolve({ success: true, data: null }),
      saveTabs: () => Promise.resolve({ success: true }),
      loadTempOutput: () => Promise.resolve({ success: true, data: null }),
      saveTempOutput: () => Promise.resolve({ success: true })
    },
    session: {
      loadTabs: () => Promise.resolve({ success: true, data: null }),
      saveTabs: () => Promise.resolve({ success: true }),
      loadTempOutput: () => Promise.resolve({ success: true, data: null }),
      saveTempOutput: () => Promise.resolve({ success: true })
    }
  },
  invoke: vi.fn()
}));

const mockKubectlStatus = vi.fn();
const mockKubectlEnable = vi.fn();
const mockKubectlInstallOptions = vi.fn();

vi.mock('../kube.api', () => ({
  kubeApi: {
    kubectlStatus: (req: unknown) => mockKubectlStatus(req),
    kubectlEnable: (req: unknown) => mockKubectlEnable(req),
    kubectlInstallOptions: () => mockKubectlInstallOptions(),
    kubectlInstall: vi.fn(),
    kubectlInstallCancel: vi.fn(),
    onStreamEvent: vi.fn(() => () => {})
  }
}));

vi.mock('../useKubeStream', () => ({
  useKubeStream: () => ({
    start: vi.fn(),
    stop: vi.fn()
  })
}));

import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { KubeKubectlTab } from './KubeKubectlTab';

const sampleTab: KubeTab = {
  id: 'tab-1',
  title: 'kubectl',
  kubeTool: 'kubectl',
  kubeClusterId: 'c1'
};

describe('KubeKubectlTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

    mockKubectlInstallOptions.mockResolvedValue({
      platform: 'linux',
      arch: 'amd64',
      supported: true,
      commands: [
        {
          id: 'apt',
          label: 'Ubuntu / Debian (apt)',
          shell: 'bash',
          command: 'sudo apt-get install -y kubectl',
          needsAdmin: true
        }
      ]
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders install panel when not installed and not enabled', async () => {
    mockKubectlStatus.mockResolvedValue({
      installed: false,
      enabled: false
    });

    render(<KubeKubectlTab tab={sampleTab} />);

    expect(await screen.findByText('A local kubectl for minikube')).toBeDefined();
    expect(await screen.findByText('Or install it yourself')).toBeDefined();
    const turnOnBtn = screen.getByRole('button', { name: 'Turn it on for this device' });
    expect((turnOnBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders install panel in header area when enabled but not installed', async () => {
    mockKubectlStatus.mockResolvedValue({
      installed: false,
      enabled: true
    });

    render(<KubeKubectlTab tab={sampleTab} />);

    expect(await screen.findByText(/kubectl · minikube/)).toBeDefined();
    expect(await screen.findByText('Or install it yourself')).toBeDefined();
  });

  it('enables the turn-on button and hides panel when installed', async () => {
    mockKubectlStatus.mockResolvedValue({
      installed: true,
      path: '/usr/bin/kubectl',
      enabled: false
    });

    render(<KubeKubectlTab tab={sampleTab} />);

    expect(await screen.findByText('A local kubectl for minikube')).toBeDefined();
    expect(screen.queryByText('Or install it yourself')).toBeNull();
    const turnOnBtn = screen.getByRole('button', { name: 'Turn it on for this device' });
    expect((turnOnBtn as HTMLButtonElement).disabled).toBe(false);
  });
});
