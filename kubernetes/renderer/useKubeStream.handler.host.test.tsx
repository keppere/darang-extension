// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

const listeners = new Set<(e: KubeStreamEvent) => void>();
vi.mock('./kube.api', () => ({
  kubeApi: {
    onStreamEvent: (cb: (e: KubeStreamEvent) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    streamStop: vi.fn(() => Promise.resolve()),
    streamWrite: vi.fn(() => Promise.resolve()),
    streamResize: vi.fn(() => Promise.resolve())
  }
}));

import { useKubeStream } from './useKubeStream';

beforeEach(() => listeners.clear());
afterEach(cleanup);

describe('useKubeStream handler', () => {
  it('gives events to the latest handler, without restarting the stream when it changes', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ on }) => useKubeStream('k1', on), {
      initialProps: { on: first }
    });
    await act(() => result.current.start(() => Promise.resolve({ streamId: 's1' })));
    const event: KubeStreamEvent = { id: 'k1', streamId: 's1', kind: 'data', data: 'x' };
    act(() => [...listeners].forEach(l => l(event)));
    expect(first).toHaveBeenCalledTimes(1);

    rerender({ on: second });
    expect(listeners.size).toBe(1);
    act(() => [...listeners].forEach(l => l(event)));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
