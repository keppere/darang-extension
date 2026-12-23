// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

// The cluster facade loads the tabs store, which reads the workspace's projects bridge at load.
vi.hoisted(() => {
  (globalThis as unknown as { window: { electron?: unknown } }).window.electron = { project: {} };
});

const promTest = vi.fn();
vi.mock('@ext/kubernetes/renderer/kube.api', () => ({
  kubeApi: { promTest: (...a: unknown[]) => promTest(...a) }
}));
vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

import { useKubeStore } from '@ext/kubernetes/renderer/kube.store';
import { useKubeMetricsConfigStore } from '@ext/kubernetes/renderer/kubeMetricsConfig.store';
import { useMetricsSettingsTarget } from '@ext/kubernetes/renderer/metricsSettingsTarget.store';
import { KubeMetricsPage } from './KubeMetricsPage';

const cluster = (id: string, name: string) => ({ id, name }) as KubeClusterConfig;

beforeEach(() => {
  promTest.mockReset();
  localStorage.clear();
  useKubeMetricsConfigStore.setState({ byCluster: {} });
  useMetricsSettingsTarget.setState({ clusterId: undefined });
  useKubeStore.setState({ clusters: [cluster('a', 'Alpha'), cluster('b', 'Beta')] });
});
afterEach(cleanup);

describe('KubeMetricsPage', () => {
  it('asks for a cluster first when none is saved', () => {
    useKubeStore.setState({ clusters: [] });
    render(<KubeMetricsPage />);
    expect(screen.getByText(/Save a Kubernetes cluster first/)).toBeDefined();
  });

  it("starts on the cluster whose chart opened Settings, and keeps each cluster's own settings", () => {
    useMetricsSettingsTarget.setState({ clusterId: 'b' });
    useKubeMetricsConfigStore.getState().set('b', { source: 'metrics-server' });
    render(<KubeMetricsPage />);

    expect((screen.getByLabelText('Cluster') as HTMLElement).textContent).toContain('Beta');
    expect((screen.getByLabelText('Metrics source') as HTMLElement).textContent).toContain(
      'Kubernetes Metrics Server'
    );
  });

  it('follows Settings being opened again from another cluster', () => {
    const { rerender } = render(<KubeMetricsPage />);
    expect((screen.getByLabelText('Cluster') as HTMLElement).textContent).toContain('Alpha');
    useMetricsSettingsTarget.setState({ clusterId: 'b' });
    rerender(<KubeMetricsPage />);
    return waitFor(() =>
      expect((screen.getByLabelText('Cluster') as HTMLElement).textContent).toContain('Beta')
    );
  });

  it('tests the Prometheus of the chosen cluster, and re-detects with redetect set', async () => {
    useMetricsSettingsTarget.setState({ clusterId: 'b' });
    promTest.mockResolvedValue({
      ok: true,
      latencyMs: 12,
      source: 'monitoring/prometheus-k8s:9090'
    });
    render(<KubeMetricsPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await screen.findByText(/Connected in 12 ms/);
    expect(promTest).toHaveBeenCalledWith(expect.objectContaining({ id: 'b', provider: 'auto' }));

    fireEvent.click(screen.getByRole('button', { name: 'Re-detect' }));
    await waitFor(() =>
      expect(promTest).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'b', redetect: true })
      )
    );
  });
});
