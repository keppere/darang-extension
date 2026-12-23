// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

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

const listResourcesMock = vi.fn();
vi.mock('../kube.api', () => ({
  kubeApi: {
    listResources: (...args: unknown[]) => listResourcesMock(...args),
    metrics: vi.fn().mockResolvedValue({ kind: 'nodes', available: true, rows: [], readAt: 0 }),
    reachabilityGet: vi.fn().mockResolvedValue({ id: 'cluster-1', ok: true, since: 0 }),
    setVisible: vi.fn().mockResolvedValue(undefined)
  }
}));

vi.mock('./charts/KubeChart', () => ({
  KubeChart: ({ option, height, className }: KubeChartProps) => (
    <div
      data-testid="mock-kube-chart"
      data-height={height}
      className={className}
      data-option={JSON.stringify(option)}
    />
  )
}));

let mockNodeMetrics = {
  available: true as boolean | null,
  reason: undefined as string | undefined,
  version: 1,
  series: vi.fn(() => [] as MetricReading[]),
  keys: vi.fn(() => [] as string[])
};

vi.mock('../metricsHistory.store', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMetricsSeries: () => mockNodeMetrics
  };
});

import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import { KubeOverviewTab } from './KubeOverviewTab';
import type { KubeTableResult } from '@ext/kubernetes/shared/types';
import type { KubeChartProps } from './charts/types';
import type { MetricReading } from '../metricsHistory.store';

const tab = {
  id: 'tab-overview',
  title: 'Cluster Overview',
  kubeClusterId: 'cluster-1'
} as KubeTab;

function mockTable(
  kind: string,
  resource: string,
  names: string[],
  objects?: Array<Record<string, unknown>>
): KubeTableResult {
  return {
    resource: {
      group: kind === 'Deployment' ? 'apps' : '',
      version: 'v1',
      resource,
      kind,
      singular: kind.toLowerCase(),
      namespaced: kind !== 'Node' && kind !== 'Namespace',
      verbs: ['list'],
      shortNames: []
    },
    columns: [
      { name: 'Name', type: 'string', priority: 0 },
      { name: 'Status', type: 'string', priority: 0 }
    ],
    rows: names.map(n => [n, 'Ready']),
    refs: names.map(name => ({
      group: kind === 'Deployment' ? 'apps' : '',
      version: 'v1',
      resource,
      kind,
      name
    })),
    objects: objects ?? names.map(name => ({ metadata: { name }, status: {} }))
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useKubeStore.setState({
    clusters: [
      {
        id: 'cluster-1',
        name: 'prod-cluster',
        kind: 'kubernetes',
        contextName: 'prod',
        serverUrl: 'https://api.k8s.example',
        authKind: 'token',
        insecureSkipTlsVerify: false,
        credentialSource: 'sealed',
        readOnly: false
      }
    ],
    loaded: true,
    connections: { 'cluster-1': { state: 'connected', serverVersion: 'v1.30.0' } },
    resources: {},
    scope: {}
  });

  listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
    return Promise.resolve(mockTable('Node', key?.resource ?? 'nodes', ['item-1']));
  });

  mockNodeMetrics = {
    available: true,
    reason: undefined,
    version: 1,
    series: vi.fn(() => []),
    keys: vi.fn(() => [])
  };
});
afterEach(cleanup);

describe('KubeOverviewTab reachability', () => {
  it('greys numbers with opacity class and changes stamp text when cluster is not reachable', async () => {
    let container: HTMLElement;
    await act(async () => {
      const res = render(<KubeOverviewTab tab={tab} />);
      container = res.container;
    });

    // Healthy cluster has normal opacity and says "Updated hh:mm:ss"
    const numbersSection = container!.querySelector('.p-4');
    expect(numbersSection?.className).not.toContain('opacity-50');
    expect(screen.getByText(/Updated .+/)).toBeDefined();

    // Mark cluster not reachable
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'cluster-1',
        ok: false,
        since: Date.now(),
        error: 'ECONNREFUSED'
      });
    });

    // Stamp text says "Last updated hh:mm:ss, the cluster is not reachable"
    expect(screen.getByText(/Last updated .+, the cluster is not reachable/)).toBeDefined();

    // Numbers are greyed with opacity-50
    expect(numbersSection?.className).toContain('opacity-50');
  });

  it('does NOT show metrics-server banner when cluster is not reachable', async () => {
    mockNodeMetrics = {
      available: false,
      reason: 'metrics-server is not installed',
      version: 1,
      series: vi.fn(() => []),
      keys: vi.fn(() => [])
    };

    // 1. When cluster is not reachable: NO metrics-server banner
    useKubeStore.getState().setReachability({
      id: 'cluster-1',
      ok: false,
      since: Date.now(),
      error: 'ECONNREFUSED'
    });

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    expect(
      screen.queryByText(/metrics-server is not installed or available in this cluster/)
    ).toBeNull();

    // 2. When cluster is healthy / reachable, banner is shown because metrics are missing
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'cluster-1',
        ok: true,
        since: Date.now()
      });
    });

    expect(
      screen.getByText(/metrics-server is not installed or available in this cluster/)
    ).toBeDefined();
  });
});
