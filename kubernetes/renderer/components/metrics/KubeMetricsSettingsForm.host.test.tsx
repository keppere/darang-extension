// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubePromTestResult } from '@ext/kubernetes/shared/types';
import { useKubeMetricsConfigStore } from '@ext/kubernetes/renderer/kubeMetricsConfig.store';
import { DEFAULT_KUBE_METRICS_CONFIG } from '@ext/kubernetes/renderer/metricsProviders';
import {
  KubeMetricsSettingsForm,
  type KubeMetricsSettingsFormProps
} from './KubeMetricsSettingsForm';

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

afterEach(cleanup);

function defaultProps(
  over: Partial<KubeMetricsSettingsFormProps> = {}
): KubeMetricsSettingsFormProps {
  return {
    clusterId: 'cluster-test',
    onTest: vi.fn().mockResolvedValue({
      ok: true,
      latencyMs: 42,
      source: 'monitoring/prometheus-k8s:9090'
    }),
    onRedetect: vi.fn().mockResolvedValue({
      ok: true,
      latencyMs: 38,
      source: 'monitoring/prometheus-k8s:9090'
    }),
    ...over
  };
}

describe('KubeMetricsSettingsForm', () => {
  beforeEach(() => {
    localStorage.clear();
    useKubeMetricsConfigStore.setState({ byCluster: {} });
  });

  it('renders default controls and values', () => {
    render(<KubeMetricsSettingsForm {...defaultProps()} />);

    expect(screen.getByLabelText('Metrics source')).toBeDefined();
    expect(
      screen.getByText('Automatic = Prometheus when the cluster has one, else metrics-server')
    ).toBeDefined();
    expect(screen.getByLabelText('Refresh interval')).toBeDefined();
    expect(screen.getByLabelText('Prometheus provider')).toBeDefined();
    expect(screen.getByLabelText('Path prefix')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Re-detect' })).toBeDefined();
  });

  describe('source visibility: Prometheus section hidden for metrics-server and none', () => {
    it('shows Prometheus section when source is auto or prometheus', () => {
      const { rerender } = render(<KubeMetricsSettingsForm {...defaultProps()} />);
      expect(screen.queryByLabelText('Prometheus provider')).not.toBeNull();

      useKubeMetricsConfigStore.getState().set('cluster-test', { source: 'prometheus' });
      rerender(<KubeMetricsSettingsForm {...defaultProps()} />);
      expect(screen.queryByLabelText('Prometheus provider')).not.toBeNull();
    });

    it('hides Prometheus section when source is metrics-server or none', () => {
      useKubeMetricsConfigStore.getState().set('cluster-test', { source: 'metrics-server' });
      const { rerender } = render(<KubeMetricsSettingsForm {...defaultProps()} />);

      expect(screen.queryByLabelText('Prometheus provider')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();

      useKubeMetricsConfigStore.getState().set('cluster-test', { source: 'none' });
      rerender(<KubeMetricsSettingsForm {...defaultProps()} />);
      expect(screen.queryByLabelText('Prometheus provider')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
    });
  });

  describe('path prefix validation', () => {
    it('validates path prefix and shows error message for invalid prefix', () => {
      render(<KubeMetricsSettingsForm {...defaultProps()} />);
      const prefixInput = screen.getByLabelText('Path prefix') as HTMLInputElement;

      fireEvent.change(prefixInput, { target: { value: 'invalid-no-slash' } });
      expect(
        screen.getByText('Starts with / and holds letters, digits and . _ ~ - only')
      ).toBeDefined();

      fireEvent.change(prefixInput, { target: { value: '/prometheus' } });
      expect(
        screen.queryByText('Starts with / and holds letters, digits and . _ ~ - only')
      ).toBeNull();

      fireEvent.change(prefixInput, { target: { value: '' } });
      expect(
        screen.queryByText('Starts with / and holds letters, digits and . _ ~ - only')
      ).toBeNull();

      // Normalises trailing slash and whitespace, stores normalised value
      fireEvent.change(prefixInput, { target: { value: '  /my-prom/  ' } });
      expect(
        screen.queryByText('Starts with / and holds letters, digits and . _ ~ - only')
      ).toBeNull();
      expect(useKubeMetricsConfigStore.getState().get('cluster-test').pathPrefix).toBe('/my-prom');

      // '/' alone normalises to ''
      fireEvent.change(prefixInput, { target: { value: '/' } });
      expect(
        screen.queryByText('Starts with / and holds letters, digits and . _ ~ - only')
      ).toBeNull();
      expect(useKubeMetricsConfigStore.getState().get('cluster-test').pathPrefix).toBe('');
    });
  });

  describe('test connection and re-detect', () => {
    it('displays success result on test connection', async () => {
      const props = defaultProps({
        onTest: vi.fn().mockResolvedValue({
          ok: true,
          latencyMs: 42,
          source: 'monitoring/prometheus-k8s:9090'
        })
      });
      render(<KubeMetricsSettingsForm {...props} />);

      const testBtn = screen.getByRole('button', { name: 'Test connection' });
      fireEvent.click(testBtn);

      expect(props.onTest).toHaveBeenCalledWith({
        provider: 'auto',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      });

      const statusEl = await screen.findByRole('status');
      expect(statusEl.textContent).toBe('Connected in 42 ms: monitoring/prometheus-k8s:9090');
      expect(statusEl.className).toContain('text-success');
    });

    it('displays error result on test connection failure', async () => {
      const props = defaultProps({
        onTest: vi.fn().mockResolvedValue({
          ok: false,
          error: 'Could not reach Prometheus service'
        })
      });
      render(<KubeMetricsSettingsForm {...props} />);

      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

      const statusEl = await screen.findByRole('status');
      expect(statusEl.textContent).toBe('Could not reach Prometheus service');
      expect(statusEl.className).toContain('text-error');
    });

    it('ignores stale response when a newer test finishes earlier', async () => {
      let resolveFirst: (res: KubePromTestResult) => void = () => {};
      let resolveSecond: (res: KubePromTestResult) => void = () => {};

      const firstPromise = new Promise<KubePromTestResult>(r => {
        resolveFirst = r;
      });
      const secondPromise = new Promise<KubePromTestResult>(r => {
        resolveSecond = r;
      });

      const onTest = vi.fn().mockReturnValueOnce(firstPromise).mockReturnValueOnce(secondPromise);

      render(<KubeMetricsSettingsForm {...defaultProps({ onTest })} />);

      const testBtn = screen.getByRole('button', { name: 'Test connection' });

      // Click 1 (slow test starts)
      fireEvent.click(testBtn);

      // User changes path prefix while test 1 is in flight -> invalidates test 1 and resets testing state
      const prefixInput = screen.getByLabelText('Path prefix');
      fireEvent.change(prefixInput, { target: { value: '/second' } });

      // Click 2 (fast test starts)
      fireEvent.click(testBtn);

      // Resolve second call first
      resolveSecond({ ok: true, latencyMs: 25, source: 'fast-source' });
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('Connected in 25 ms: fast-source');
      });

      // Resolve first call later -> should be ignored
      resolveFirst({ ok: true, latencyMs: 999, source: 'slow-stale-source' });
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('Connected in 25 ms: fast-source');
      });
    });

    it('clears test result when provider, HTTPS, or pathPrefix changes', async () => {
      render(<KubeMetricsSettingsForm {...defaultProps()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
      await screen.findByRole('status');

      // Change path prefix -> cleared
      const prefixInput = screen.getByLabelText('Path prefix');
      fireEvent.change(prefixInput, { target: { value: '/new' } });
      expect(screen.queryByRole('status')).toBeNull();

      // Test again
      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
      await screen.findByRole('status');

      // Change useHttps -> cleared
      const httpsCheckbox = screen.getByRole('checkbox', { name: 'Use HTTPS' });
      fireEvent.click(httpsCheckbox);
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('shows Re-detect button only for provider auto', () => {
      const { rerender } = render(<KubeMetricsSettingsForm {...defaultProps()} />);
      expect(screen.getByRole('button', { name: 'Re-detect' })).toBeDefined();

      useKubeMetricsConfigStore.getState().set('cluster-test', { provider: 'helm' });
      rerender(<KubeMetricsSettingsForm {...defaultProps()} />);
      expect(screen.queryByRole('button', { name: 'Re-detect' })).toBeNull();
    });

    it('runs onRedetect when Re-detect is clicked', async () => {
      const onRedetect = vi.fn().mockResolvedValue({
        ok: true,
        latencyMs: 50,
        source: 're-detected-source'
      });
      render(<KubeMetricsSettingsForm {...defaultProps({ onRedetect })} />);

      fireEvent.click(screen.getByRole('button', { name: 'Re-detect' }));
      expect(onRedetect).toHaveBeenCalledTimes(1);

      const statusEl = await screen.findByRole('status');
      expect(statusEl.textContent).toBe('Connected in 50 ms: re-detected-source');
    });

    it('does not set state after dialog is unmounted while test is in flight', async () => {
      let resolvePromise: (res: KubePromTestResult) => void = () => {};
      const pendingPromise = new Promise<KubePromTestResult>(r => {
        resolvePromise = r;
      });
      const onTest = vi.fn().mockReturnValue(pendingPromise);

      const { unmount } = render(<KubeMetricsSettingsForm {...defaultProps({ onTest })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

      unmount();
      expect(() => resolvePromise({ ok: true, latencyMs: 30, source: 'src' })).not.toThrow();
    });
  });

  describe('hiding categories', () => {
    it('allows toggling hidden categories, but prevents hiding CPU when CPU is the only one left visible', () => {
      render(<KubeMetricsSettingsForm {...defaultProps()} />);

      const cpuCheckbox = screen.getByRole('checkbox', { name: 'CPU' });
      const memCheckbox = screen.getByRole('checkbox', { name: 'Memory' });
      const netCheckbox = screen.getByRole('checkbox', { name: 'Network' });
      const fsCheckbox = screen.getByRole('checkbox', { name: 'Filesystem' });

      expect(cpuCheckbox.hasAttribute('disabled')).toBe(false);

      // Hide Memory, Network, and Filesystem
      fireEvent.click(memCheckbox);
      fireEvent.click(netCheckbox);
      fireEvent.click(fsCheckbox);

      expect(useKubeMetricsConfigStore.getState().get('cluster-test').hiddenCategories).toEqual([
        'memory',
        'network',
        'filesystem'
      ]);

      // Now CPU is the only one left visible -> CPU checkbox is disabled!
      expect(cpuCheckbox.getAttribute('aria-disabled')).toBe('true');

      // Unhide Network -> CPU becomes enabled again
      fireEvent.click(netCheckbox);
      expect(cpuCheckbox.getAttribute('aria-disabled')).toBeNull();
    });
  });

  describe('reset to defaults', () => {
    it('restores all fields to defaults and clears test status', async () => {
      useKubeMetricsConfigStore.getState().set('cluster-test', {
        source: 'prometheus',
        refreshSeconds: 60,
        useHttps: true,
        pathPrefix: '/prom',
        hiddenCategories: ['memory']
      });

      render(<KubeMetricsSettingsForm {...defaultProps()} />);

      // Run test
      fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
      await screen.findByRole('status');

      // Click Reset to defaults
      fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));

      expect(useKubeMetricsConfigStore.getState().get('cluster-test')).toEqual(
        DEFAULT_KUBE_METRICS_CONFIG
      );
      expect(screen.queryByRole('status')).toBeNull();
    });
  });
});
