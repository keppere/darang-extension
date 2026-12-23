// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

const mocks = vi.hoisted(() => ({ helmReleases: vi.fn(), helmRelease: vi.fn() }));
vi.mock('../kube.api', () => ({ kubeApi: mocks }));
vi.mock('../useKubeNamespaces', () => ({ useKubeNamespaces: () => ['default'] }));
vi.mock('./YamlBox', () => ({ YamlBox: () => null }));

import { KubeHelmTab } from './KubeHelmTab';

const release = {
  name: 'shop',
  namespace: 'default',
  chart: 'shop-1.0.0',
  status: 'deployed',
  revision: 1,
  updated: '2026-01-01T00:00:00Z'
};
const tab = (release?: { namespace: string; name: string }) =>
  ({
    id: 't1',
    title: 'Helm',
    kubeClusterId: 'c1',
    kubeToolArgs: release ? { release } : {}
  }) as unknown as KubeTab;

beforeEach(() => {
  mocks.helmReleases.mockReset().mockResolvedValue([release]);
  mocks.helmRelease.mockReset().mockResolvedValue({ ...release, history: [], values: '' });
});
afterEach(cleanup);

describe('KubeHelmTab', () => {
  it('reads the releases once on mount (twice at most under <StrictMode>)', async () => {
    render(
      <StrictMode>
        <KubeHelmTab tab={tab()} />
      </StrictMode>
    );
    await waitFor(() => expect(screen.getAllByText('shop').length).toBeGreaterThan(0));
    expect(mocks.helmReleases.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('reads again on Refresh and does not read a release until one is asked for', async () => {
    const { rerender } = render(<KubeHelmTab tab={tab()} />);
    await waitFor(() => expect(mocks.helmReleases).toHaveBeenCalledTimes(1));
    expect(mocks.helmRelease).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(mocks.helmReleases).toHaveBeenCalledTimes(2));

    // Asked again for a release: its detail is read once, and the list is not read again.
    rerender(<KubeHelmTab tab={tab({ namespace: 'default', name: 'shop' })} />);
    await waitFor(() => expect(mocks.helmRelease).toHaveBeenCalledTimes(1));
    expect(mocks.helmReleases).toHaveBeenCalledTimes(2);
  });
});
