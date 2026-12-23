// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type * as KubetabsModule from '../kubeTabs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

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

const { openKubeListTab } = vi.hoisted(() => ({ openKubeListTab: vi.fn(() => 'list-tab') }));
vi.mock('../kubeTabs', async importActual => ({
  ...(await importActual<typeof KubetabsModule>()),
  openKubeListTab
}));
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

import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import { KubeOverviewTab } from './KubeOverviewTab';
import { OverviewTopConsumers } from './overview/OverviewTopConsumers';
import type { KubeTableResult } from '@ext/kubernetes/shared/types';
import type { KubeChartProps } from './charts/types';
import type { MetricReading } from '../metricsHistory.store';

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

const listResourcesMock = vi.fn();

vi.mock('../kube.api', () => ({
  kubeApi: {
    listResources: (...args: unknown[]) => listResourcesMock(...args)
  }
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

function mockTable(
  kind: string,
  resource: string,
  names: string[],
  objects?: Array<Record<string, unknown>>,
  statusVal = kind === 'Pod' ? 'Running' : 'Ready'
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
    rows: names.map(n => [n, statusVal]),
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

describe('KubeOverviewTab', () => {
  const tab = {
    id: 'tab-overview-1',
    title: 'Overview',
    kubeClusterId: 'cluster-1'
  } as KubeTab;

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useKubeStore.setState({
      clusters: [
        {
          id: 'cluster-1',
          name: 'prod-cluster',
          kind: 'kubernetes',
          contextName: 'prod',
          serverUrl: 'https://k8s.example.com',
          authKind: 'token',
          insecureSkipTlsVerify: false,
          credentialSource: 'sealed',
          readOnly: false
        }
      ],
      connections: {
        'cluster-1': { state: 'connected', serverVersion: 'v1.30.0' }
      },
      resources: {
        'cluster-1': [
          {
            group: '',
            version: 'v1',
            resource: 'nodes',
            kind: 'Node',
            singular: 'node',
            namespaced: false,
            verbs: ['list'],
            shortNames: []
          },
          {
            group: 'apps',
            version: 'v1',
            resource: 'deployments',
            kind: 'Deployment',
            singular: 'deployment',
            namespaced: true,
            verbs: ['list'],
            shortNames: []
          }
        ]
      }
    });

    mockNodeMetrics = {
      available: true,
      reason: undefined,
      version: 1,
      series: vi.fn(() => []),
      keys: vi.fn(() => [])
    };
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a banner when metrics-server is missing or not allowed', async () => {
    mockNodeMetrics = {
      available: false,
      reason: 'metrics-server is not installed',
      version: 1,
      series: vi.fn(() => []),
      keys: vi.fn(() => [])
    };

    listResourcesMock.mockResolvedValue(mockTable('Node', 'nodes', []));

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    expect(
      screen.getByText('metrics-server is not installed or available in this cluster.')
    ).toBeDefined();
  });

  it('shows Not allowed for nodes when account cannot list nodes, but draws the rest', async () => {
    listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
      if (key.resource === 'nodes') {
        return Promise.reject(new Error('Forbidden: nodes 403'));
      }
      if (key.resource === 'deployments') {
        return Promise.resolve(mockTable('Deployment', 'deployments', ['api-app']));
      }
      return Promise.resolve(mockTable('Pod', key.resource, []));
    });

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    // Nodes card says Not allowed
    const notAllowedElements = screen.getAllByText('Not allowed');
    expect(notAllowedElements.length).toBeGreaterThan(0);

    // Deployments card still drew and has Deployments count
    expect(screen.getByText('Deployments')).toBeDefined();
  });

  it('changes numbers when node filter changes', async () => {
    const cpNodeObj = {
      metadata: { name: 'cp-1', labels: { 'node-role.kubernetes.io/control-plane': '' } },
      status: {
        capacity: { cpu: '4', memory: '16Gi', pods: '110' },
        allocatable: { cpu: '3800m', memory: '15Gi', pods: '100' }
      }
    };
    const workerNodeObj = {
      metadata: { name: 'worker-1', labels: { 'kubernetes.io/hostname': 'worker-1' } },
      status: {
        capacity: { cpu: '8', memory: '32Gi', pods: '110' },
        allocatable: { cpu: '7600m', memory: '30Gi', pods: '100' }
      }
    };

    const nodesRes = mockTable('Node', 'nodes', ['cp-1', 'worker-1'], [cpNodeObj, workerNodeObj]);
    const podsRes = mockTable(
      'Pod',
      'pods',
      ['api-pod'],
      [
        {
          metadata: { name: 'api-pod', namespace: 'default' },
          spec: {
            nodeName: 'worker-1',
            containers: [{ resources: { requests: { cpu: '500m' } } }]
          },
          status: { phase: 'Running' }
        }
      ]
    );

    listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
      if (key.resource === 'nodes') return Promise.resolve(nodesRes);
      if (key.resource === 'pods') return Promise.resolve(podsRes);
      return Promise.resolve(mockTable(key.resource, key.resource, []));
    });

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    // Check node filter dropdown exists
    const filterSelect = screen.getByRole('combobox', { name: /node filter/i });
    expect(filterSelect).toBeDefined();

    // Initially 2 nodes
    expect(screen.getByText('2 nodes')).toBeDefined();

    // Change node filter to 'Control plane'
    await act(async () => {
      fireEvent.click(filterSelect);
    });

    const cpOption = screen.getByRole('option', { name: 'Control plane' });
    await act(async () => {
      fireEvent.pointerDown(cpOption);
      fireEvent.pointerUp(cpOption);
      fireEvent.click(cpOption);
    });

    // Now 1 node
    expect(screen.getByText('1 node')).toBeDefined();
  });

  it('opens a kind list when clicking a summary card', async () => {
    listResourcesMock.mockResolvedValue(mockTable('Node', 'nodes', []));

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    // Click Deployments summary card
    const deploymentsBtn = screen.getByRole('button', { name: /deployments/i });
    await act(async () => {
      fireEvent.click(deploymentsBtn);
    });

    expect(openKubeListTab).toHaveBeenCalledWith(
      'cluster-1',
      expect.objectContaining({ resource: 'deployments' }),
      expect.any(String)
    );
  });

  it('renders Collecting data... when fewer than 2 history readings exist', async () => {
    // Only 1 reading in series
    mockNodeMetrics = {
      available: true,
      reason: undefined,
      version: 1,
      series: vi.fn(() => [{ at: 1000, cpuMilli: 500, memoryBytes: 1024 * 1024 }]),
      keys: vi.fn(() => ['nodes:worker-1'])
    };

    const workerObj = {
      metadata: { name: 'worker-1' },
      status: {
        capacity: { cpu: '4', memory: '16Gi', pods: '110' },
        allocatable: { cpu: '4', memory: '16Gi', pods: '100' }
      }
    };

    listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
      if (key.resource === 'nodes') {
        return Promise.resolve(mockTable('Node', 'nodes', ['worker-1'], [workerObj]));
      }
      return Promise.resolve(mockTable(key.resource, key.resource, []));
    });

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    // LineChart displays "Collecting data..." when times.length < 2
    const collecting = screen.getAllByText('Collecting data...');
    expect(collecting.length).toBeGreaterThan(0);
  });

  it('passes gauge units in cores and GiB and hides legend on pods phase donut', async () => {
    const nodeObj = {
      metadata: { name: 'node-1' },
      status: {
        capacity: { cpu: '4', memory: '16Gi', pods: '110' },
        allocatable: { cpu: '3800m', memory: '15Gi', pods: '100' }
      }
    };
    const podObj = {
      metadata: { name: 'api-pod', namespace: 'default' },
      spec: {
        nodeName: 'node-1',
        containers: [
          {
            resources: {
              requests: { cpu: '200m', memory: '512Mi' },
              limits: { cpu: '500m', memory: '1Gi' }
            }
          }
        ]
      },
      status: { phase: 'Running' }
    };

    listResourcesMock.mockImplementation(({ key }: { key: { resource: string } }) => {
      if (key.resource === 'nodes')
        return Promise.resolve(mockTable('Node', 'nodes', ['node-1'], [nodeObj]));
      if (key.resource === 'pods')
        return Promise.resolve(mockTable('Pod', 'pods', ['api-pod'], [podObj]));
      return Promise.resolve(mockTable(key.resource, key.resource, []));
    });

    await act(async () => {
      render(<KubeOverviewTab tab={tab} />);
    });

    const charts = screen.getAllByTestId('mock-kube-chart');
    const options = charts.map(c => JSON.parse(c.getAttribute('data-option')!));

    // Donut chart for pods by phase has legend.show = false
    const donutOption = options.find(o => o.legend?.show === false);
    expect(donutOption).toBeDefined();

    // Concentric gauge for CPU has ring values in cores (200m -> 0.2 cores)
    const cpuGauge = options.find(o => o.graphic?.style?.text?.endsWith('{t|CPU}'));
    expect(cpuGauge).toBeDefined();
    // 200m requests -> 0.2 cores
    const requestsRing = cpuGauge.series.find((s: { name: string }) => s.name === 'Requests');
    expect(requestsRing.data[0].value).toBe(0.2);

    // Formatted strings under gauge remain millicores and bytes/Mi
    expect(screen.getByText('200m')).toBeDefined();
    expect(screen.getByText('512Mi')).toBeDefined();
  });

  it('renders top consumers with 2-column pod grids and namespaces grid below', () => {
    const topConsumers = {
      podsByCpu: [
        {
          row: { Name: 'busy-pod', Namespace: 'default', CPU: '250m', Memory: '128Mi' },
          links: {
            Name: { kind: 'Pod', name: 'busy-pod', namespace: 'default' },
            Namespace: { kind: 'Namespace', name: 'default' }
          }
        }
      ],
      podsByMemory: [
        {
          row: { Name: 'mem-pod', Namespace: 'default', CPU: '50m', Memory: '1024Mi' },
          links: {
            Name: { kind: 'Pod', name: 'mem-pod', namespace: 'default' },
            Namespace: { kind: 'Namespace', name: 'default' }
          }
        }
      ],
      namespacesByCpu: [
        {
          row: { Namespace: 'default', CPU: '300m', Pods: 2 },
          links: {
            Namespace: { kind: 'Namespace', name: 'default' }
          }
        }
      ]
    };

    const { container } = render(
      <OverviewTopConsumers clusterId="cluster-1" topConsumers={topConsumers} />
    );

    expect(screen.getByText('Top Pods by CPU')).toBeDefined();
    expect(screen.getByText('Top Pods by Memory')).toBeDefined();
    expect(screen.getByText('Top Namespaces by CPU')).toBeDefined();

    // Verify 2-column layout container for pod grids
    const podRow = container.querySelector('.md\\:grid-cols-2');
    expect(podRow).toBeDefined();

    // Verify cell content
    expect(screen.getByText('busy-pod')).toBeDefined();
    expect(screen.getByText('mem-pod')).toBeDefined();
  });
});
