// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetricsFooter } from './MetricsFooter';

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
vi.mock('@ext/kubernetes/renderer/kubeTime', () => ({ useKubeZone: () => 'UTC' }));

const base = {
  sourceConfig: 'auto' as const,
  promResult: null,
  onOpenSettings: vi.fn()
};

describe('MetricsFooter', () => {
  afterEach(cleanup);

  it('says nothing false while detecting: no "No Prometheus found"', () => {
    render(<MetricsFooter {...base} using="metrics-server" detecting promDetected={null} />);

    expect(screen.queryByText(/No Prometheus found/)).toBeNull();
    expect(screen.getByText('Looking for Prometheus…')).toBeDefined();
  });

  it('says "No Prometheus found" only once detection found none', () => {
    render(
      <MetricsFooter {...base} using="metrics-server" detecting={false} promDetected={false} />
    );

    expect(screen.getByText('metrics-server · No Prometheus found')).toBeDefined();
  });

  it('names the detected Prometheus when the object has nothing to chart', () => {
    render(
      <MetricsFooter
        {...base}
        using="prometheus"
        promDetected
        detectedSource="monitoring/prometheus-k8s:9090"
        noTarget
      />
    );

    expect(screen.getByText('Prometheus · monitoring/prometheus-k8s:9090')).toBeDefined();
    expect(screen.queryByText(/No Prometheus found/)).toBeNull();
  });

  it('Prometheus exists but has no data for the object: says that, not "No Prometheus found"', () => {
    render(
      <MetricsFooter {...base} using="metrics-server" detecting={false} promDetected={true} />
    );

    expect(
      screen.getByText('metrics-server · Prometheus has no data for this object')
    ).toBeDefined();
    expect(screen.queryByText(/No Prometheus found/)).toBeNull();
  });

  it('Prometheus chosen and the query not answered yet: no "No Prometheus found" warning', () => {
    render(
      <MetricsFooter
        {...base}
        using="prometheus"
        promDetected
        detectedSource="monitoring/prometheus-k8s:9090"
      />
    );

    expect(screen.getByText('Prometheus · monitoring/prometheus-k8s:9090')).toBeDefined();
    expect(screen.queryByText(/No Prometheus found/)).toBeNull();
    expect(screen.queryByText('Open settings')).toBeNull();
  });

  it('a chosen metrics-server is not described as a missing Prometheus', () => {
    render(<MetricsFooter {...base} sourceConfig="metrics-server" using="metrics-server" />);

    expect(screen.getByText('metrics-server · since you opened this cluster')).toBeDefined();
  });
});
