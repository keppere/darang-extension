// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubePromRangeResult, KubePromTarget } from '@ext/kubernetes/shared/types';
import {
  _resetPrometheusMemory,
  forgetPrometheusMemory,
  NO_PROMETHEUS_TTL_MS,
  useKubeMetricsData
} from './useKubeMetricsData';
import { useKubeMetricsConfigStore } from './kubeMetricsConfig.store';

const promRangeMock = vi.fn();
const promTestMock = vi.fn();

vi.mock('./kube.api', () => ({
  kubeApi: {
    promRange: (...args: unknown[]) => promRangeMock(...args),
    promTest: (...args: unknown[]) => promTestMock(...args)
  }
}));

const targetPod: KubePromTarget = {
  kind: 'pods',
  namespace: 'default',
  pods: ['pod-a']
};

const sampleSuccessResult: KubePromRangeResult = {
  available: true,
  source: 'monitoring/prometheus-k8s:9090',
  times: [1000, 2000],
  series: {
    'cpu.usage': [0.1, 0.2]
  },
  readAt: 2000
};

const sampleUnavailableResult: KubePromRangeResult = {
  available: false,
  reason: '403 Forbidden: service proxy not permitted',
  times: [],
  series: {},
  readAt: 2000
};

describe('useKubeMetricsData', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    cleanup();
    vi.clearAllTimers();
    _resetPrometheusMemory();
    promRangeMock.mockReset();
    promTestMock.mockReset();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    useKubeMetricsConfigStore.setState({ byCluster: {} });
    if (typeof localStorage !== 'undefined') localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    _resetPrometheusMemory();
    useKubeMetricsConfigStore.setState({ byCluster: {} });
    if (typeof localStorage !== 'undefined') localStorage.clear();
    vi.useRealTimers();
  });

  describe('source values', () => {
    it('source: none -> using is none and Prometheus is never asked', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'none' });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('none');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toBeNull();
      expect(result.current.reason).toBeUndefined();
      expect(promRangeMock).not.toHaveBeenCalled();

      unmount();
    });

    it('source: metrics-server -> using is metrics-server and Prometheus is never asked', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'metrics-server' });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('metrics-server');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toBeNull();
      expect(result.current.reason).toBeUndefined();
      expect(promRangeMock).not.toHaveBeenCalled();

      unmount();
    });

    it('source: prometheus -> calls Prometheus and returns result when available', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      expect(result.current.using).toBe('prometheus');
      expect(result.current.prom.loading).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('prometheus');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toEqual(sampleSuccessResult);
      expect(result.current.reason).toBeUndefined();
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      unmount();
    });

    it('source: prometheus with available: false -> stays using prometheus with reason and no fall-back', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'prometheus' });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('prometheus');
      expect(result.current.reason).toBe(sampleUnavailableResult.reason);
      expect(result.current.prom.result).toEqual(sampleUnavailableResult);

      unmount();
    });
  });

  describe('auto mode', () => {
    it('while first answer is pending using is metrics-server and prom.loading is true; switches to prometheus on available: true', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });

      let resolvePromise!: (val: KubePromRangeResult) => void;
      promRangeMock.mockImplementation(
        () =>
          new Promise<KubePromRangeResult>(res => {
            resolvePromise = res;
          })
      );

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      // Pending state:
      expect(result.current.using).toBe('metrics-server');
      expect(result.current.prom.loading).toBe(true);
      expect(result.current.reason).toBeUndefined();

      // Resolve with available: true
      await act(async () => {
        resolvePromise(sampleSuccessResult);
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('prometheus');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toEqual(sampleSuccessResult);
      expect(result.current.reason).toBeUndefined();

      unmount();
    });

    it('when Prometheus answers available: false -> using is metrics-server with reason', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('metrics-server');
      expect(result.current.reason).toBe('No Prometheus found, showing metrics-server');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toEqual(sampleUnavailableResult);

      unmount();
    });

    it('when call fails/throws -> using is metrics-server with reason and error in prom.result', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockRejectedValue(new Error('Connection refused'));

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('metrics-server');
      expect(result.current.reason).toBe('No Prometheus found, showing metrics-server');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result?.available).toBe(false);
      expect(result.current.prom.result?.reason).toBe('Connection refused');

      unmount();
    });

    it('null target + Prometheus available -> using is prometheus, detecting false, no range query sent', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({
        ok: true,
        source: 'monitoring/prometheus-k8s:9090'
      });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: null,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('prometheus');
      expect(result.current.detecting).toBe(false);
      expect(promRangeMock).not.toHaveBeenCalled();

      unmount();
    });

    it('first render in auto mode -> detecting true and reason undefined', () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      expect(result.current.detecting).toBe(true);
      expect(result.current.reason).toBeUndefined();

      unmount();
    });

    it('Prometheus there but without data for this target -> promDetected stays true, using is metrics-server', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({ ok: true, source: 'monitoring/prometheus-k8s:9090' });
      promRangeMock.mockResolvedValue({
        available: false,
        reason: 'No data for these pods',
        source: 'monitoring/prometheus-k8s:9090',
        times: [],
        series: {},
        readAt: 1
      });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('metrics-server');
      expect(result.current.autoPromAvailable).toBe(false);
      expect(result.current.promDetected).toBe(true);

      unmount();
    });

    it('a second panel starts from what the first learned: not detecting, promDetected true', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({ ok: true, source: 'monitoring/prometheus-k8s:9090' });

      const first = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: null, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      first.unmount();

      const second = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: null, range: '1h' })
      );
      expect(second.result.current.detecting).toBe(false);
      expect(second.result.current.promDetected).toBe(true);
      expect(second.result.current.detectedSource).toBe('monitoring/prometheus-k8s:9090');
      expect(promTestMock).toHaveBeenCalledTimes(1);

      second.unmount();
    });

    it('Prometheus absent -> autoPromAvailable === false and the metrics-server reason', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({
        ok: false,
        error: 'No Prometheus found'
      });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.autoPromAvailable).toBe(false);
      expect(result.current.using).toBe('metrics-server');
      expect(result.current.reason).toBe('No Prometheus found, showing metrics-server');

      unmount();
    });
  });

  describe('5-minute memory and refresh', () => {
    it('does not ask Prometheus again for 5 minutes after unavailable, but refresh() resets it', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      // First mount asks Prometheus
      const { result: r1, unmount: u1 } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(1);
      expect(r1.current.using).toBe('metrics-server');
      u1();

      // Second mount within 5 minutes does NOT ask Prometheus
      const { result: r2, unmount: u2 } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(1);
      expect(r2.current.using).toBe('metrics-server');
      expect(r2.current.reason).toBe('No Prometheus found, showing metrics-server');

      // Calling refresh() clears the 5-minute memory and asks Prometheus again
      await act(async () => {
        r2.current.refresh();
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(2);

      u2();
    });

    it('does not remember "no data for this target" as "no Prometheus": another target is still asked', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValueOnce({
        available: false,
        reason: 'Prometheus answered but has no data for this target.',
        source: 'monitoring/prometheus-k8s:9090',
        times: [],
        series: {},
        readAt: 1
      });
      promRangeMock.mockResolvedValueOnce(sampleSuccessResult);

      const first = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(first.result.current.using).toBe('metrics-server');
      first.unmount();

      const other: KubePromTarget = { kind: 'pods', namespace: 'default', pods: ['pod-b'] };
      const second = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: other, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(2);
      expect(second.result.current.using).toBe('prometheus');
      second.unmount();
    });

    it('a new range of the same target keeps Prometheus as the source and the old answer until the new one lands', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValueOnce(sampleSuccessResult);
      let finish: (value: KubePromRangeResult) => void = () => undefined;
      promRangeMock.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));

      const { result, rerender } = renderHook(
        ({ range }: { range: '1h' | '4h' }) =>
          useKubeMetricsData({ clusterId: 'c1', target: targetPod, range }),
        { initialProps: { range: '1h' } }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.using).toBe('prometheus');

      rerender({ range: '4h' });
      // The answer for 4 h is pending: nothing flips to metrics-server, and the 1 h answer stays until it is replaced.
      expect(result.current.using).toBe('prometheus');
      expect(result.current.prom.result).toEqual(sampleSuccessResult);
      expect(result.current.prom.loading).toBe(true);

      await act(async () => finish({ ...sampleSuccessResult, readAt: 9000 }));
      expect(result.current.using).toBe('prometheus');
      expect(result.current.prom.result?.readAt).toBe(9000);
      expect(promRangeMock).toHaveBeenLastCalledWith(expect.objectContaining({ range: '4h' }));
    });

    it('retries Prometheus automatically after 5 minutes expire in auto mode', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'auto',
        refreshSeconds: 15
      });
      promRangeMock.mockResolvedValueOnce(sampleUnavailableResult);

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(1);
      expect(result.current.using).toBe('metrics-server');

      // Within 5 minutes, 15s polls do not probe Prometheus
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // Now prepare success for next call
      promRangeMock.mockResolvedValueOnce(sampleSuccessResult);

      // Advance to full 5 minutes
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NO_PROMETHEUS_TTL_MS - 60_000);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(2);
      expect(result.current.using).toBe('prometheus');

      unmount();
    });

    it('forgetPrometheusMemory(clusterId) forgets cached negative results', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const { unmount: u1 } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(1);
      u1();

      forgetPrometheusMemory('c1');

      const { unmount: u2 } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(2);

      u2();
    });
  });

  describe('polling, interval, and document.hidden', () => {
    it('polls on refreshSeconds interval when using prometheus', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 15
      });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // 15 seconds later
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(2);

      // Another 15 seconds later
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(3);

      unmount();
    });

    it('refreshSeconds: 0 polls only on mount, change, and refresh()', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 0
      });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // Advance by 60 seconds -> no periodic polling
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      unmount();
    });

    it('sticky unavailable in prometheus mode does not poll every tick on interval', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 15
      });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const { unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // 15s, 30s ticks do not probe Prometheus
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      unmount();
    });

    it('skips tick while document.hidden and reads at once when visible again', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 15
      });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: targetPod,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // Hide document
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });

      // Tick fires while hidden
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      // Tick was skipped!
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // Document becomes visible
      await act(async () => {
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });

      // Read at once!
      expect(promRangeMock).toHaveBeenCalledTimes(2);

      unmount();
    });
  });

  describe('staleness, cancellation and target memoisation', () => {
    it('target null or enabled false reads nothing', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({
          clusterId: 'c1',
          target: null,
          range: '1h'
        })
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.using).toBe('metrics-server');
      expect(result.current.prom.loading).toBe(false);
      expect(result.current.prom.result).toBeNull();
      expect(promRangeMock).not.toHaveBeenCalled();

      unmount();
    });

    it('re-created inline target object does not trigger duplicate reads if JSON is identical', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 0
      });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { rerender, unmount } = renderHook(
        ({ target }) =>
          useKubeMetricsData({
            clusterId: 'c1',
            target,
            range: '1h'
          }),
        {
          initialProps: {
            target: { kind: 'pods', namespace: 'default', pods: ['pod-a'] } as KubePromTarget
          }
        }
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      // Re-render with brand new object reference but same JSON
      rerender({
        target: { kind: 'pods', namespace: 'default', pods: ['pod-a'] }
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(1);

      unmount();
    });

    it('stale answers from previous target are ignored when a new target finishes first', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 0
      });

      let resolveSlowTarget!: (val: KubePromRangeResult) => void;
      const slowTargetResult: KubePromRangeResult = {
        available: true,
        source: 'slow',
        times: [100],
        series: { 'cpu.usage': [0.1] },
        readAt: 100
      };

      const fastTargetResult: KubePromRangeResult = {
        available: true,
        source: 'fast',
        times: [200],
        series: { 'cpu.usage': [0.9] },
        readAt: 200
      };

      promRangeMock.mockImplementation(({ target }: { target: KubePromTarget }) => {
        if (target.kind === 'pods' && target.pods[0] === 'slow-pod') {
          return new Promise<KubePromRangeResult>(res => {
            resolveSlowTarget = res;
          });
        }
        return Promise.resolve(fastTargetResult);
      });

      const { result, rerender, unmount } = renderHook(
        ({ target }) =>
          useKubeMetricsData({
            clusterId: 'c1',
            target,
            range: '1h'
          }),
        {
          initialProps: {
            target: { kind: 'pods', namespace: 'default', pods: ['slow-pod'] } as KubePromTarget
          }
        }
      );

      expect(result.current.prom.loading).toBe(true);

      // Switch to fast pod before slow pod resolves
      rerender({
        target: { kind: 'pods', namespace: 'default', pods: ['fast-pod'] }
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      // Fast pod landed
      expect(result.current.prom.result).toEqual(fastTargetResult);

      // Now slow pod finishes late
      await act(async () => {
        resolveSlowTarget(slowTargetResult);
        await vi.advanceTimersByTimeAsync(0);
      });

      // Result remains fastTargetResult (slow pod answer was dropped)
      expect(result.current.prom.result).toEqual(fastTargetResult);

      unmount();
    });

    it('a probe that says "no" after a query found Prometheus changes nothing and is not remembered', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      let answerProbe: (v: { ok: boolean }) => void = () => {};
      promTestMock.mockReturnValue(new Promise(resolve => (answerProbe = resolve)));
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const first = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(first.result.current.promDetected).toBe(true);

      await act(async () => {
        answerProbe({ ok: false });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(first.result.current.promDetected).toBe(true);
      expect(first.result.current.autoPromAvailable).toBe(true);
      first.unmount();

      // Nothing was remembered from the stale "no": the next panel has to ask.
      const second = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      expect(second.result.current.promDetected).toBeNull();
      second.unmount();
    });

    it('a query that throws does not turn a detected Prometheus into "no Prometheus"', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({ ok: true, source: 'monitoring/prometheus-k8s:9090' });
      promRangeMock.mockRejectedValue(new Error('proxy timed out'));

      const { result, unmount } = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.promDetected).toBe(true);
      expect(result.current.using).toBe('metrics-server');
      unmount();
    });

    it('a cluster a query already found without Prometheus starts the next panel without "looking for"', async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promRangeMock.mockResolvedValue(sampleUnavailableResult);

      const first = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      first.unmount();

      const second = renderHook(() =>
        useKubeMetricsData({ clusterId: 'c1', target: targetPod, range: '1h' })
      );
      expect(second.result.current.detecting).toBe(false);
      expect(second.result.current.promDetected).toBe(false);
      second.unmount();
    });

    it("under <StrictMode> detection settles once on the cluster's answer, with or without a target", async () => {
      useKubeMetricsConfigStore.getState().set('c1', { source: 'auto' });
      promTestMock.mockResolvedValue({ ok: true, source: 'monitoring/prometheus-k8s:9090' });

      const { result, unmount } = renderHook(
        () => useKubeMetricsData({ clusterId: 'c1', target: null, range: '1h' }),
        { wrapper: StrictMode }
      );
      expect(result.current.detecting).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.detecting).toBe(false);
      expect(result.current.promDetected).toBe(true);
      expect(result.current.detectedSource).toBe('monitoring/prometheus-k8s:9090');
      expect(promRangeMock).not.toHaveBeenCalled();

      unmount();
    });

    it('under <StrictMode> double-mount leaves exactly one timer and one in-flight read', async () => {
      useKubeMetricsConfigStore.getState().set('c1', {
        source: 'prometheus',
        refreshSeconds: 15
      });
      promRangeMock.mockResolvedValue(sampleSuccessResult);

      const { result, unmount } = renderHook(
        () =>
          useKubeMetricsData({
            clusterId: 'c1',
            target: targetPod,
            range: '1h'
          }),
        { wrapper: StrictMode }
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(result.current.prom.result).toEqual(sampleSuccessResult);

      const callsAfterMount = promRangeMock.mock.calls.length;

      // Exactly 1 poll occurs on next 15s interval (not 2 from double mount)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect(promRangeMock).toHaveBeenCalledTimes(callsAfterMount + 1);

      unmount();

      // Advancing again after unmount triggers no further calls
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(promRangeMock).toHaveBeenCalledTimes(callsAfterMount + 1);
    });
  });
});
