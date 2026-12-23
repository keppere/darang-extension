// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { KubeContextInfo } from '@ext/kubernetes/shared/types';
import { emptyKubeDraft } from './kubeKind';
import type { DialogContext } from '@host/renderer/connectionDialog';

const kubeApi = vi.hoisted(() => ({
  trustExec: vi.fn(),
  importPreview: vi.fn(),
  detectLocal: vi.fn()
}));
vi.mock('../kube.api', () => ({ kubeApi }));
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('../openKubeCluster', () => ({ openKubeCluster: vi.fn() }));

import { KubeClusterSection, KubeCredentialsSection } from './kubeSections';

const identity = { name: 'eks', environment: 'development' as const, color: '' };

const context = (extra: Partial<KubeContextInfo> = {}): KubeContextInfo =>
  ({
    contextName: 'eks',
    clusterName: 'eks',
    serverUrl: 'https://api.example.com',
    authKind: 'exec',
    exec: { command: 'aws', args: ['eks', 'get-token'], hash: 'plugin-hash' },
    referencedFiles: [],
    insecureSkipTlsVerify: false,
    credentialSource: 'sealed',
    loopback: false,
    ...extra
  }) as KubeContextInfo;

const ctx = (): DialogContext =>
  ({ isNew: true, cache: { get: () => undefined, set: vi.fn() } }) as unknown as DialogContext;

const draftFor = (info: KubeContextInfo) => ({
  ...emptyKubeDraft(),
  id: 'k1',
  handle: 'h1',
  contexts: [info],
  contextName: info.contextName
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const renderCredentials = (info: KubeContextInfo) =>
  render(
    <KubeCredentialsSection
      draft={draftFor(info)}
      patch={vi.fn()}
      errors={{}}
      identity={identity}
      ctx={ctx()}
    />
  );

describe('the credentials section', () => {
  it('lets the user approve a credential plugin before any Test', async () => {
    kubeApi.trustExec.mockResolvedValue(undefined);
    renderCredentials(context());
    fireEvent.click(screen.getByRole('button', { name: 'Run it on this device' }));
    await waitFor(() =>
      expect(kubeApi.trustExec).toHaveBeenCalledWith({
        id: 'k1',
        hash: 'plugin-hash',
        import: { handle: 'h1', contextName: 'eks' }
      })
    );
    expect(await screen.findByText('Approved. Test again.')).toBeDefined();
  });

  it('does not say a cluster on this computer is synced', () => {
    renderCredentials(context({ loopback: true }));
    expect(screen.getByText(/not synced/)).toBeDefined();
    expect(screen.queryByText(/synced to Darang Server/)).toBeNull();
    cleanup();
    renderCredentials(context({ loopback: false }));
    expect(screen.getByText(/synced to Darang Server/)).toBeDefined();
  });
});

describe('the cluster section', () => {
  const renderCluster = (draft = emptyKubeDraft(), strict = false) => {
    const tree = (d: typeof draft) => (
      <KubeClusterSection draft={d} patch={vi.fn()} errors={{}} identity={identity} ctx={ctx()} />
    );
    const view = render(strict ? <StrictMode>{tree(draft)}</StrictMode> : tree(draft));
    return {
      rerender: (d: typeof draft) =>
        view.rerender(strict ? <StrictMode>{tree(d)}</StrictMode> : tree(d))
    };
  };

  beforeEach(() => {
    kubeApi.detectLocal.mockResolvedValue([]);
    kubeApi.importPreview.mockResolvedValue({ handle: 'h', sourceLabel: 'x', contexts: [] });
  });

  it('looks for local kubeconfigs once, not on every edit', async () => {
    const { rerender } = renderCluster();
    await waitFor(() => expect(kubeApi.detectLocal).toHaveBeenCalledTimes(1));
    rerender({ ...emptyKubeDraft(), source: 'paste', pasted: 'abc' });
    rerender({ ...emptyKubeDraft(), source: 'paste', pasted: 'abcd' });
    expect(kubeApi.detectLocal).toHaveBeenCalledTimes(1);
  });

  it('reads the file named by a prefilled form on arrival, and only then', async () => {
    const prefilled = {
      ...emptyKubeDraft(),
      source: 'file' as const,
      filePath: '/home/me/.kube/config'
    };
    const { rerender } = renderCluster(prefilled);
    await waitFor(() => expect(kubeApi.importPreview).toHaveBeenCalledTimes(1));
    expect(kubeApi.importPreview).toHaveBeenCalledWith({
      type: 'file',
      path: '/home/me/.kube/config'
    });
    rerender({ ...prefilled, sourceLabel: 'changed' });
    expect(kubeApi.importPreview).toHaveBeenCalledTimes(1);
  });

  it('still reads the prefilled file when React mounts it twice (StrictMode, dev builds)', async () => {
    renderCluster(
      { ...emptyKubeDraft(), source: 'file' as const, filePath: '/home/me/.kube/config' },
      true
    );
    await waitFor(() => expect(kubeApi.importPreview).toHaveBeenCalled());
    expect(kubeApi.importPreview.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
