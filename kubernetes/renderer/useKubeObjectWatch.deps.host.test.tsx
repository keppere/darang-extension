// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeObjectRef, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { useKubeObjectWatch } from './useKubeObjectWatch';
import { resetObjectViewCache } from './objectViewCache';

const objectMock = vi.fn();
const watchStartMock = vi.fn();
const watchStopMock = vi.fn();
let batchListeners = 0;

vi.mock('./kube.api', () => ({
  kubeApi: {
    object: (...args: unknown[]) => objectMock(...args),
    watchStart: (...args: unknown[]) => watchStartMock(...args),
    watchStop: (...args: unknown[]) => watchStopMock(...args),
    onWatchBatch: (_cb: (batch: KubeWatchBatch) => void) => {
      batchListeners++;
      return () => {
        batchListeners--;
      };
    }
  }
}));

const ref = (name: string): KubeObjectRef => ({
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name,
  namespace: 'default'
});
const settle = () => act(() => new Promise(r => setTimeout(r, 20)));

beforeEach(() => {
  let n = 0;
  batchListeners = 0;
  resetObjectViewCache();
  objectMock
    .mockReset()
    .mockImplementation(() => Promise.resolve(JSON.stringify({ metadata: { name: 'x' } })));
  watchStartMock.mockReset().mockImplementation(() => Promise.resolve({ watchId: `w${++n}` }));
  watchStopMock.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('useKubeObjectWatch effect dependencies', () => {
  it('under <StrictMode> leaves one subscription and one live watch', async () => {
    const { result, unmount } = renderHook(() => useKubeObjectWatch('c1', ref('a')), {
      wrapper: StrictMode
    });
    await settle();
    expect(result.current.live).toBe(true);
    expect(batchListeners).toBe(1);
    expect(watchStartMock.mock.calls.length - watchStopMock.mock.calls.length).toBe(1);
    unmount();
    expect(batchListeners).toBe(0);
  });

  it('does not read again when the ref is re-passed as a new object with the same identity', async () => {
    const { rerender } = renderHook(({ r }) => useKubeObjectWatch('c1', r), {
      initialProps: { r: ref('a') }
    });
    await settle();
    rerender({ r: ref('a') });
    await settle();
    expect(objectMock).toHaveBeenCalledTimes(1);
    expect(watchStartMock).toHaveBeenCalledTimes(1);
  });

  it('reads the other object when the name changes, loading and not live until it lands', async () => {
    const { result, rerender } = renderHook(({ r }) => useKubeObjectWatch('c1', r), {
      initialProps: { r: ref('a') }
    });
    await settle();
    objectMock.mockImplementation(() => new Promise(() => undefined));
    rerender({ r: ref('b') });
    expect(result.current.loading).toBe(true);
    expect(result.current.live).toBe(false);
    expect(objectMock).toHaveBeenCalledTimes(2);
    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w1');
  });

  it('reads again on reload', async () => {
    const { result } = renderHook(() => useKubeObjectWatch('c1', ref('a')));
    await settle();
    await act(() => result.current.reload());
    await settle();
    expect(objectMock).toHaveBeenCalledTimes(2);
  });
});
