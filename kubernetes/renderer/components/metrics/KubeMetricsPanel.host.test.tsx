// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  _resetMetricsHistoryStore,
  useMetricsHistoryStore,
  type MetricsScope
} from '@ext/kubernetes/renderer/metricsHistory.store';
import { useKubeMetricsConfigStore } from '@ext/kubernetes/renderer/kubeMetricsConfig.store';
import { _resetPrometheusMemory } from '@ext/kubernetes/renderer/useKubeMetricsData';
import type { KubeMetrics } from '@ext/kubernetes/shared/types';
import { KubeMetricsPanel } from './KubeMetricsPanel';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { useUIStore } = await import('@renderer/store/ui.store');
const { useMetricsSettingsTarget } =
  await import('@ext/kubernetes/renderer/metricsSettingsTarget.store');

// Mock KubeChart so we test component rendering, option construction, and empty states cleanly
vi.mock('../charts/KubeChart', () => ({
  KubeChart: vi.fn(({ option, height, className }) => (
    <div
      data-testid="mock-kube-chart"
      data-height={height}
      className={className}
      data-option={JSON.stringify(option)}
    />
  ))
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

const metricsMock = vi.fn();
const listResourcesMock = vi.fn();
const promRangeMock = vi.fn();
const promTestMock = vi.fn();

vi.mock('@ext/kubernetes/renderer/kube.api', () => ({
  kubeApi: {
    metrics: (...args: unknown[]) => metricsMock(...args),
    listResources: (...args: unknown[]) => listResourcesMock(...args),
    promRange: (...args: unknown[]) => promRangeMock(...args),
    promTest: (...args: unknown[]) => promTestMock(...args),
    watchStart: vi.fn(),
    watchStop: vi.fn()
  }
}));

function setupStoreScope(
  clusterId: string,
  scope: MetricsScope,
  readings: KubeMetrics[] = [],
  available: boolean | null = true,
  reason?: string
) {
  const store = useMetricsHistoryStore.getState();
  store.request(clusterId, scope);
  for (const r of readings) {
    store.recordRead(clusterId, scope, r);
  }
  if (available === false) {
    if (reason && (reason.toLowerCase().includes('forbidden') || reason.includes('403'))) {
      const sKey = scope.kind === 'nodes' ? 'nodes' : `pods:${scope.namespace ?? ''}`;
      store.setScopeUnavailable(clusterId, sKey, reason);
    } else {
      store.setNoMetricsServer(clusterId, reason);
    }
  }
}

/** The Prometheus range is a dropdown: open it and press the option (the list picks on the pointer's release). */
async function chooseRange(label: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
  const option = screen.getByRole('option', { name: label });
  fireEvent.pointerDown(option);
  fireEvent.mouseDown(option);
  fireEvent.pointerUp(option);
  fireEvent.mouseUp(option);
  fireEvent.click(option);
  await waitFor(() => expect(rangeShown()).toContain(label));
}
const rangeShown = () => screen.getByRole('combobox', { name: 'Time range' }).textContent;

describe('KubeMetricsPanel', () => {
  beforeEach(() => {
    _resetMetricsHistoryStore();
    _resetPrometheusMemory();
    useKubeMetricsConfigStore.setState({ byCluster: {} });
    listResourcesMock.mockReset();
    promRangeMock.mockReset().mockResolvedValue({
      available: false,
      reason: 'No Prometheus found',
      times: [],
      series: {},
      readAt: Date.now()
    });
    promTestMock.mockReset().mockResolvedValue({
      ok: true,
      latencyMs: 42,
      source: 'monitoring/prometheus-k8s:9090'
    });
    metricsMock.mockReset().mockResolvedValue({
      kind: 'pods',
      available: true,
      readAt: Date.now(),
      rows: []
    });
  });

  afterEach(() => {
    cleanup();
    _resetMetricsHistoryStore();
    _resetPrometheusMemory();
    useKubeMetricsConfigStore.setState({ byCluster: {} });
  });

  it('returns null for an object kind without metrics (e.g. ConfigMap) or null object', () => {
    const { container: c1 } = render(
      <KubeMetricsPanel clusterId="c1" object={{ kind: 'ConfigMap', metadata: { name: 'cfg' } }} />
    );
    expect(c1.firstChild).toBeNull();

    const { container: c2 } = render(<KubeMetricsPanel clusterId="c1" object={null} />);
    expect(c2.firstChild).toBeNull();
  });

  it('renders "Collecting data..." when fewer than two readings exist', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);
    expect(screen.getByText('Collecting data...')).toBeDefined();
  });

  it('renders "metrics-server is not installed in this cluster" when available is false without forbidden reason', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    setupStoreScope(
      'c1',
      { kind: 'pods', namespace: 'default' },
      [],
      false,
      'No metrics-server installed'
    );

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    expect(screen.getByText('metrics-server is not installed in this cluster')).toBeDefined();
  });

  it('renders "Not allowed to read metrics here" when forbidden reason is present', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    setupStoreScope(
      'c1',
      { kind: 'pods', namespace: 'default' },
      [],
      false,
      'User forbidden (403)'
    );

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    expect(screen.getByText('Not allowed to read metrics here')).toBeDefined();
  });

  it('renders a Pod as one usage line, with the requests and limits of its spec as lines', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' },
      spec: {
        containers: [
          {
            name: 'app',
            resources: {
              requests: { cpu: '100m', memory: '128Mi' },
              limits: { cpu: '500m', memory: '256Mi' }
            }
          },
          {
            name: 'sidecar',
            resources: {
              requests: { cpu: '200m', memory: '64Mi' }
            }
          }
        ]
      }
    };

    const now = Date.now();
    setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, [
      {
        kind: 'pods',
        available: true,
        readAt: now - 15000,
        rows: [
          {
            namespace: 'default',
            name: 'my-pod',
            cpuMilli: 150,
            memoryBytes: 150 * 1024 * 1024,
            containers: [
              { name: 'app', cpuMilli: 100, memoryBytes: 100 * 1024 * 1024 },
              { name: 'sidecar', cpuMilli: 50, memoryBytes: 50 * 1024 * 1024 }
            ]
          }
        ]
      },
      {
        kind: 'pods',
        available: true,
        readAt: now,
        rows: [
          {
            namespace: 'default',
            name: 'my-pod',
            cpuMilli: 170,
            memoryBytes: 160 * 1024 * 1024,
            containers: [
              { name: 'app', cpuMilli: 110, memoryBytes: 105 * 1024 * 1024 },
              { name: 'sidecar', cpuMilli: 60, memoryBytes: 55 * 1024 * 1024 }
            ]
          }
        ]
      }
    ]);

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    const chart = screen.getByTestId('mock-kube-chart');
    const option = JSON.parse(chart.getAttribute('data-option') || '{}');

    // One usage line, the same shape a Prometheus chart has: values in millicores while everything is under one core.
    expect(option.series.map((s: { name: string }) => s.name)).toEqual(['Usage']);
    expect(option.series[0].data).toEqual([150, 170]);

    // Requests (100m + 200m) and limits (500m) from the pod's spec, and the value line says them.
    const markLines = option.series[0].markLine.data;
    expect(markLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Requests', value: 300 }),
        expect.objectContaining({ name: 'Limits', value: 500 })
      ])
    );
    expect(screen.getByText('Now 170 m · Requests 300 · Limits 500')).toBeDefined();
  });

  it('renders a Node with allocatable line and concentric gauge', () => {
    const node = {
      kind: 'Node',
      metadata: { name: 'node-1' },
      status: {
        allocatable: { cpu: '4', memory: '16384Mi' },
        capacity: { cpu: '4', memory: '16384Mi' }
      }
    };

    const now = Date.now();
    setupStoreScope('c1', { kind: 'nodes' }, [
      {
        kind: 'nodes',
        available: true,
        readAt: now - 15000,
        rows: [
          {
            name: 'node-1',
            cpuMilli: 1200,
            memoryBytes: 4096 * 1024 * 1024
          }
        ]
      },
      {
        kind: 'nodes',
        available: true,
        readAt: now,
        rows: [
          {
            name: 'node-1',
            cpuMilli: 1600,
            memoryBytes: 4096 * 1024 * 1024
          }
        ]
      }
    ]);

    render(<KubeMetricsPanel clusterId="c1" object={node} />);

    // Two mock charts are rendered: ConcentricGauge and LineChart
    const charts = screen.getAllByTestId('mock-kube-chart');
    expect(charts.length).toBe(2);

    const gaugeOption = JSON.parse(charts[0].getAttribute('data-option') || '{}');
    const lineOption = JSON.parse(charts[1].getAttribute('data-option') || '{}');

    // Gauge has usage ring and 40% centre text (1.6 / 4 = 40%)
    expect(gaugeOption.graphic.style.text).toContain('{v|40%}');

    // Line chart has Allocatable markLine at 4 cores
    const markLines = lineOption.series[0].markLine.data;
    expect(markLines).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Allocatable', value: 4 })])
    );
  });

  it('renders a Deployment with its busiest pods and an "others" series when it has more than the chart draws', async () => {
    const deployment = {
      kind: 'Deployment',
      metadata: { name: 'web-deploy', namespace: 'default' },
      spec: {
        selector: { matchLabels: { app: 'web' } }
      }
    };

    // 14 pods
    const pods = Array.from({ length: 14 }, (_, i) => ({
      metadata: {
        name: `web-pod-${i + 1}`,
        namespace: 'default',
        labels: { app: 'web' }
      }
    }));

    listResourcesMock.mockResolvedValue({
      objects: pods,
      rows: [],
      refs: []
    });

    const now = Date.now();
    const readings: KubeMetrics[] = [];
    for (let t = 0; t < 2; t++) {
      const readAt = now - (1 - t) * 15000;
      const rows = pods.map((p, i) => ({
        namespace: 'default',
        name: p.metadata.name,
        cpuMilli: (i + 1) * 100, // pod 14 has the highest use, pod 1 the lowest
        memoryBytes: (i + 1) * 50 * 1024 * 1024
      }));

      readings.push({
        kind: 'pods',
        available: true,
        readAt,
        rows
      });
    }

    setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, readings);

    render(<KubeMetricsPanel clusterId="c1" object={deployment} />);

    // The chart is drawn from what the store has at once, and redrawn when the pod list arrives.
    let option: { series: { name: string }[] } = { series: [] };
    await waitFor(() => {
      option = JSON.parse(
        screen.getByTestId('mock-kube-chart').getAttribute('data-option') || '{}'
      );
      // The 7 busiest pods and everything else folded into 'others': 8 series, the most the chart draws.
      expect(option.series.length).toBe(8);
    });
    const seriesNames = option.series.map((s: { name: string }) => s.name);
    expect(seriesNames).toContain('web-pod-14');
    expect(seriesNames).toContain('web-pod-8');
    expect(seriesNames).not.toContain('web-pod-7');
    expect(seriesNames).toContain('others');
  });

  it('toggles between CPU and Memory tabs', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    const now = Date.now();
    setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, [
      {
        kind: 'pods',
        available: true,
        readAt: now - 15000,
        rows: [
          { namespace: 'default', name: 'my-pod', cpuMilli: 250, memoryBytes: 256 * 1024 * 1024 }
        ]
      },
      {
        kind: 'pods',
        available: true,
        readAt: now,
        rows: [
          { namespace: 'default', name: 'my-pod', cpuMilli: 300, memoryBytes: 260 * 1024 * 1024 }
        ]
      }
    ]);

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    // Initial is CPU
    let chart = screen.getByTestId('mock-kube-chart');
    let option = JSON.parse(chart.getAttribute('data-option') || '{}');
    expect(option.series[0].data).toEqual([250, 300]);

    // Click Memory tab
    const memRadio = screen.getByRole('radio', { name: 'Memory' });
    fireEvent.click(memRadio);

    chart = screen.getByTestId('mock-kube-chart');
    option = JSON.parse(chart.getAttribute('data-option') || '{}');
    expect(option.series[0].data).toEqual([256, 260]);
  });

  it('clamps range control options and disables ranges longer than available data', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    // 10 minutes of data collected (600,000 ms)
    const now = Date.now();
    const tenMinAgo = now - 10 * 60 * 1000;
    setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, [
      {
        kind: 'pods',
        available: true,
        readAt: tenMinAgo,
        rows: [{ namespace: 'default', name: 'my-pod', cpuMilli: 100, memoryBytes: 100 }]
      },
      {
        kind: 'pods',
        available: true,
        readAt: now,
        rows: [{ namespace: 'default', name: 'my-pod', cpuMilli: 100, memoryBytes: 100 }]
      }
    ]);

    render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    // The range is a dropdown, as the Prometheus one is: 5 minutes can be chosen, the longer ranges say how much is collected so far.
    fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
    const options = screen.getAllByRole('option');
    expect(options.map(o => o.textContent?.replace('✓', ''))).toEqual([
      '5 minutes',
      '15 minutes (10m so far)',
      '1 hour (10m so far)',
      '2 hours (10m so far)'
    ]);
    expect(options[0].getAttribute('aria-disabled')).not.toBe('true');
    for (const opt of options.slice(1)) {
      expect(opt.getAttribute('aria-disabled')).toBe('true');
    }
  });

  it('releases scope request on unmount', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    const { unmount } = render(<KubeMetricsPanel clusterId="c1" object={pod} />);

    expect(useMetricsHistoryStore.getState().byCluster['c1']?.refCounts['pods:default']).toBe(1);

    unmount();
    expect(useMetricsHistoryStore.getState().byCluster['c1']?.refCounts['pods:default']).toBe(0);
  });

  it('handles React StrictMode mount/unmount cleanly', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    const { unmount } = render(
      <StrictMode>
        <KubeMetricsPanel clusterId="c1" object={pod} />
      </StrictMode>
    );

    // StrictMode mount-unmount-mount ends with refCount 1
    expect(useMetricsHistoryStore.getState().byCluster['c1']?.refCounts['pods:default']).toBe(1);

    unmount();
    expect(useMetricsHistoryStore.getState().byCluster['c1']?.refCounts['pods:default']).toBe(0);
  });

  describe('source footers', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    it('renders metrics-server footer when source is metrics-server', () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'metrics-server' });
      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(screen.getByText('metrics-server · since you opened this cluster')).toBeDefined();
    });

    it('renders auto falling back footer when auto cannot reach Prometheus', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValueOnce({
        available: false,
        reason: 'Connection refused',
        times: [],
        series: {},
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(await screen.findByText('metrics-server · No Prometheus found')).toBeDefined();
    });

    it('renders Prometheus footer with source and time when Prometheus answers', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      const readAt = new Date(2026, 10, 1, 14, 2, 11).getTime();
      promRangeMock.mockResolvedValueOnce({
        available: true,
        source: 'monitoring/prometheus-k8s:9090',
        times: [readAt - 1000, readAt],
        series: { 'cpu.usage': [0.1, 0.2] },
        readAt
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(
        await screen.findByText(
          /Prometheus · monitoring\/prometheus-k8s:9090 · read \d{2}:\d{2}:\d{2}/
        )
      ).toBeDefined();
    });

    it('renders Prometheus reason in warning color and "Open settings" button when unavailable', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValueOnce({
        available: false,
        reason: 'Forbidden to access proxy (403)',
        times: [],
        series: {},
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(await screen.findByText('Forbidden to access proxy (403)')).toBeDefined();
      const openSettingsBtn = screen.getByRole('button', { name: 'Open settings' });
      expect(openSettingsBtn).toBeDefined();

      fireEvent.click(openSettingsBtn);
      expect(useUIStore.getState().showSettings).toBe(true);
      expect(useUIStore.getState().settingsPage).toBe('kube-metrics');
      expect(useMetricsSettingsTarget.getState().clusterId).toBe('c1');
    });

    it('a Service with no pods shows the explanation and a Prometheus footer', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({
        ok: true,
        source: 'monitoring/prometheus-k8s:9090'
      });

      const service = {
        kind: 'Service',
        metadata: { name: 'my-svc', namespace: 'default' },
        spec: { selector: { app: 'no-matching-pods' } }
      };

      listResourcesMock.mockResolvedValue({
        objects: [],
        rows: [],
        refs: []
      });

      render(<KubeMetricsPanel clusterId="c1" object={service} />);

      expect(
        await screen.findByText('This Service selects no pods, so there is nothing to chart.')
      ).toBeDefined();
      expect(await screen.findByText(/Prometheus · monitoring\/prometheus-k8s:9090/)).toBeDefined();
      expect(screen.queryByText(/No Prometheus found/)).toBeNull();
    });
  });

  describe('categories per source and hiddenCategories', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    it('shows only CPU and Memory for metrics-server', () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'metrics-server' });
      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(screen.getByRole('radio', { name: 'CPU' })).toBeDefined();
      expect(screen.getByRole('radio', { name: 'Memory' })).toBeDefined();
      expect(screen.queryByRole('radio', { name: 'Network' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Filesystem' })).toBeNull();
    });

    it('shows Network and Filesystem for Prometheus', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, 0.2] },
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(await screen.findByRole('radio', { name: 'Network' })).toBeDefined();
      expect(screen.getByRole('radio', { name: 'Filesystem' })).toBeDefined();
    });

    it('removes hidden categories from config while CPU always stays', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        hiddenCategories: ['cpu', 'memory', 'network']
      });
      promRangeMock.mockResolvedValue({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, 0.2] },
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(await screen.findByRole('radio', { name: 'CPU' })).toBeDefined();
      expect(screen.queryByRole('radio', { name: 'Memory' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Network' })).toBeNull();
      expect(screen.getByRole('radio', { name: 'Filesystem' })).toBeDefined();
    });
  });

  describe('ranges and switching source', () => {
    const pod = {
      kind: 'Pod',
      metadata: { name: 'my-pod', namespace: 'default' }
    };

    it('offers the ranges of a Prometheus history in a dropdown: 1 hour to 2 months', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, 0.2] },
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      await screen.findByRole('combobox', { name: 'Time range' });
      expect(rangeShown()).toContain('1 hour');
      fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
      expect(screen.getAllByRole('option').map(o => o.textContent?.replace('✓', ''))).toEqual([
        '1 hour',
        '2 hours',
        '4 hours',
        '24 hours',
        '48 hours',
        '1 week',
        '1 month',
        '2 months'
      ]);
    });

    it('resets range to default and clamps category when switching source', async () => {
      const now = Date.now();
      setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, [
        {
          kind: 'pods',
          available: true,
          readAt: now - 600000,
          rows: [{ namespace: 'default', name: 'my-pod', cpuMilli: 10, memoryBytes: 1000 }]
        },
        {
          kind: 'pods',
          available: true,
          readAt: now,
          rows: [{ namespace: 'default', name: 'my-pod', cpuMilli: 10, memoryBytes: 1000 }]
        }
      ]);
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue({
        available: true,
        times: [1000, 2000],
        series: { 'network.rx': [100, 200] },
        readAt: Date.now()
      });

      const { rerender } = render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      // Switch to 6h and Network tab
      await screen.findByRole('combobox', { name: 'Time range' });
      await chooseRange('4 hours');
      const optNetwork = screen.getByRole('radio', { name: 'Network' });
      fireEvent.click(optNetwork);

      expect(screen.getByRole('radio', { name: 'Network' }).getAttribute('aria-checked')).toBe(
        'true'
      );
      expect(rangeShown()).toContain('4 hours');

      // Switch source to metrics-server
      useKubeMetricsConfigStore.getState().set('c1', { source: 'metrics-server' });
      rerender(<KubeMetricsPanel clusterId="c1" object={pod} />);

      // Range is reset to 5m default and category clamped to CPU
      expect((await screen.findByRole('combobox', { name: 'Time range' })).textContent).toContain(
        '5 minutes'
      );
      expect(screen.getByRole('radio', { name: 'CPU' }).getAttribute('aria-checked')).toBe('true');
      expect(screen.queryByRole('radio', { name: 'Network' })).toBeNull();
    });
  });

  describe('choosing a range in automatic mode', () => {
    it('stays on Prometheus and on the range chosen, with no detour through metrics-server', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      let finish: (value: unknown) => void = () => undefined;
      const answer = (range: string) => ({
        available: true,
        source: 'monitoring/prometheus-k8s:9090',
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, range === '4h' ? 0.9 : 0.2] },
        readAt: Date.now()
      });
      promRangeMock.mockImplementation(({ range }: { range: string }) =>
        range === '1h'
          ? Promise.resolve(answer('1h'))
          : new Promise(resolve => {
              finish = () => resolve(answer(range));
            })
      );
      const pod = { kind: 'Pod', metadata: { name: 'my-pod', namespace: 'default' } };

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);
      await screen.findByText(/Prometheus · monitoring\/prometheus-k8s:9090/);

      await chooseRange('4 hours');

      // While the 4 h answer is on its way: still Prometheus, still 4 hours, not metrics-server's ranges or footer.
      expect(rangeShown()).toContain('4 hours');
      expect(rangeShown()).not.toContain('minutes');
      expect(screen.queryByText(/metrics-server/)).toBeNull();

      await act(async () => finish(undefined));
      expect(rangeShown()).toContain('4 hours');
      expect(screen.getByText(/Prometheus · monitoring/)).toBeDefined();
      expect(promRangeMock).toHaveBeenLastCalledWith(expect.objectContaining({ range: '4h' }));
    });
  });

  describe('node gauge with Prometheus', () => {
    it('renders node gauge beside line chart with status.allocatable and usage', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      const node = {
        kind: 'Node',
        metadata: { name: 'node-1' },
        status: {
          allocatable: { cpu: '4', memory: '16384Mi' }
        }
      };

      promRangeMock.mockResolvedValueOnce({
        available: true,
        times: [1000, 2000],
        series: {
          'cpu.usage': [1.2, 1.6],
          'cpu.requests': [0.5, 0.5],
          'cpu.limits': [1.0, 1.0]
        },
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={node} />);

      const charts = await screen.findAllByTestId('mock-kube-chart');
      expect(charts.length).toBe(2);

      const gaugeOption = JSON.parse(charts[0].getAttribute('data-option') || '{}');
      expect(gaugeOption.graphic.style.text).toContain('{v|40%}'); // 1.6 / 4 = 40%

      expect(screen.getByText(/Now 1\.6 cores · Requests 0\.5 · Limits 1/)).toBeDefined();
    });
  });

  describe('node usage basis', () => {
    const node = {
      kind: 'Node',
      metadata: { name: 'node-1' },
      status: { allocatable: { cpu: '4', memory: '16384Mi' } }
    };

    it('says the CPU figure is the whole node when node-exporter answered (UAT K-12)', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValueOnce({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [1.2, 1.6] },
        usageBasis: { cpu: 'node' },
        readAt: Date.now()
      });
      render(<KubeMetricsPanel clusterId="c1" object={node} />);
      expect(await screen.findByText(/Now 1\.6 cores \(whole node\)/)).toBeDefined();
    });

    it('says the figure is only the containers when that was all there was', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValueOnce({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, 0.4] },
        usageBasis: { cpu: 'containers' },
        readAt: Date.now()
      });
      render(<KubeMetricsPanel clusterId="c1" object={node} />);
      expect(await screen.findByText(/\(containers only\)/)).toBeDefined();
    });
  });

  describe('gear', () => {
    it('opens the Settings window on Kubernetes → Metrics, for this cluster', async () => {
      useUIStore.setState({ showSettings: false, settingsPage: 'general' });
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.1, 0.2] },
        readAt: Date.now()
      });

      render(
        <KubeMetricsPanel
          clusterId="c1"
          object={{ kind: 'Pod', metadata: { name: 'my-pod', namespace: 'default' } }}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Metrics settings' }));

      expect(useUIStore.getState().showSettings).toBe(true);
      expect(useUIStore.getState().settingsPage).toBe('kube-metrics');
      expect(useMetricsSettingsTarget.getState().clusterId).toBe('c1');
    });
  });

  describe('explicit target prop', () => {
    it('renders aggregated pods chart when target prop is passed with pods', async () => {
      const now = Date.now();
      setupStoreScope('c1', { kind: 'pods', namespace: 'default' }, [
        {
          kind: 'pods',
          available: true,
          readAt: now - 15000,
          rows: [
            {
              namespace: 'default',
              name: 'target-pod-1',
              cpuMilli: 100,
              memoryBytes: 50 * 1024 * 1024
            },
            {
              namespace: 'default',
              name: 'target-pod-2',
              cpuMilli: 200,
              memoryBytes: 100 * 1024 * 1024
            }
          ]
        },
        {
          kind: 'pods',
          available: true,
          readAt: now,
          rows: [
            {
              namespace: 'default',
              name: 'target-pod-1',
              cpuMilli: 120,
              memoryBytes: 55 * 1024 * 1024
            },
            {
              namespace: 'default',
              name: 'target-pod-2',
              cpuMilli: 220,
              memoryBytes: 105 * 1024 * 1024
            }
          ]
        }
      ]);

      render(
        <KubeMetricsPanel
          clusterId="c1"
          target={{ kind: 'pods', namespace: 'default', pods: ['target-pod-1', 'target-pod-2'] }}
        />
      );

      const chart = await screen.findByTestId('mock-kube-chart');
      const option = JSON.parse(chart.getAttribute('data-option') || '{}');
      const seriesNames = option.series.map((s: { name: string }) => s.name);
      expect(seriesNames).toContain('target-pod-1');
      expect(seriesNames).toContain('target-pod-2');
    });
  });

  describe('none source', () => {
    it('renders only header gear and turned off message when source is none', () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'none' });
      const pod = {
        kind: 'Pod',
        metadata: { name: 'my-pod', namespace: 'default' }
      };

      render(<KubeMetricsPanel clusterId="c1" object={pod} />);

      expect(screen.getByText('Metrics are turned off for this cluster.')).toBeDefined();
      expect(screen.queryByRole('radio', { name: 'CPU' })).toBeNull();
      expect(screen.queryByRole('combobox', { name: 'Time range' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Metrics settings' })).toBeDefined();
    });
  });

  describe('stacked per-pod chart for multi-pod Prometheus target', () => {
    it('draws stacked per-pod chart when perPod is present for CPU', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      const ns = {
        kind: 'Namespace',
        metadata: { name: 'default' }
      };

      promRangeMock.mockResolvedValueOnce({
        available: true,
        times: [1000, 2000],
        series: { 'cpu.usage': [0.3, 0.4] },
        perPod: {
          cpu: {
            'pod-1': [0.1, 0.15],
            'pod-2': [0.2, 0.25]
          }
        },
        readAt: Date.now()
      });

      render(<KubeMetricsPanel clusterId="c1" object={ns} />);

      const chart = await screen.findByTestId('mock-kube-chart');
      const option = JSON.parse(chart.getAttribute('data-option') || '{}');
      const seriesNames = option.series.map((s: { name: string }) => s.name);
      expect(seriesNames).toContain('pod-1');
      expect(seriesNames).toContain('pod-2');
      expect(screen.getByText(/Now 400 m/)).toBeDefined();
    });
  });
});
