// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

const bridge = vi.hoisted(() => {
  const listeners = new Set<(e: KubeStreamEvent) => void>();
  return {
    listeners,
    emit: (e: KubeStreamEvent) => [...listeners].forEach(l => l(e)),
    api: {
      onStreamEvent: vi.fn((cb: (e: KubeStreamEvent) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
      streamStop: vi.fn(() => Promise.resolve()),
      streamWrite: vi.fn(() => Promise.resolve()),
      streamResize: vi.fn(() => Promise.resolve())
    }
  };
});
vi.mock('./kube.api', () => ({ kubeApi: bridge.api }));

import { useKubeStream } from './useKubeStream';

const data = (streamId: string, text: string, id = 'k1'): KubeStreamEvent => ({
  id,
  streamId,
  kind: 'data',
  data: text
});

beforeEach(() => {
  vi.clearAllMocks();
  bridge.listeners.clear();
});

describe('useKubeStream', () => {
  it('keeps what arrives before the answer that names the stream, and drops other streams', async () => {
    const seen: string[] = [];
    const { result } = renderHook(() =>
      useKubeStream('k1', e => e.kind === 'data' && seen.push(e.data))
    );
    let answer: (v: { streamId: string }) => void = () => undefined;
    let started!: Promise<void>;
    act(() => {
      started = result.current.start(() => new Promise(resolve => (answer = resolve)));
    });
    // The worker's first words beat the reply to the page.
    bridge.emit(data('s1', 'early '));
    bridge.emit(data('other', 'not mine'));
    bridge.emit(data('s1', 'x', 'another-cluster'));
    await act(async () => {
      answer({ streamId: 's1' });
      await started;
    });
    bridge.emit(data('s1', 'late'));
    expect(seen).toEqual(['early ', 'late']);
  });

  it('stops the stream and stops listening when it unmounts', async () => {
    const { result, unmount } = renderHook(() => useKubeStream('k1', () => undefined));
    await act(() => result.current.start(() => Promise.resolve({ streamId: 's1' })));
    expect(bridge.listeners.size).toBe(1);
    unmount();
    expect(bridge.api.streamStop).toHaveBeenCalledWith('k1', 's1');
    expect(bridge.listeners.size).toBe(0);
  });

  it('lets go of a stream that was overtaken while it was opening', async () => {
    const { result } = renderHook(() => useKubeStream('k1', () => undefined));
    let answer: (v: { streamId: string }) => void = () => undefined;
    let first!: Promise<void>;
    act(() => {
      first = result.current.start(() => new Promise(resolve => (answer = resolve)));
    });
    await act(() => result.current.start(() => Promise.resolve({ streamId: 's2' })));
    await act(async () => {
      answer({ streamId: 's1' });
      await first;
    });
    expect(bridge.api.streamStop).toHaveBeenCalledWith('k1', 's1');
    expect(bridge.api.streamStop).not.toHaveBeenCalledWith('k1', 's2');
  });

  it('sends keystrokes and sizes to the running stream only', async () => {
    const { result } = renderHook(() => useKubeStream('k1', () => undefined));
    result.current.write('ignored');
    expect(bridge.api.streamWrite).not.toHaveBeenCalled();
    await act(() => result.current.start(() => Promise.resolve({ streamId: 's1' })));
    result.current.write('ls\n');
    result.current.resize(100, 30);
    expect(bridge.api.streamWrite).toHaveBeenCalledWith({ id: 'k1', streamId: 's1', data: 'ls\n' });
    expect(bridge.api.streamResize).toHaveBeenCalledWith({
      id: 'k1',
      streamId: 's1',
      cols: 100,
      rows: 30
    });
  });

  it('sends the size the terminal took while its shell was opening', async () => {
    bridge.api.streamResize.mockClear();
    const { result } = renderHook(() => useKubeStream('k1', () => undefined));
    await act(() =>
      result.current.start(async () => {
        result.current.resize(90, 20);
        result.current.resize(140, 40);
        return { streamId: 's1' };
      })
    );
    expect(bridge.api.streamResize.mock.calls).toEqual([
      [{ id: 'k1', streamId: 's1', cols: 140, rows: 40 }]
    ]);
  });

  it('leaves nothing running after a StrictMode mount cycle', async () => {
    const { result, unmount } = renderHook(() => useKubeStream('k1', () => undefined), {
      wrapper: StrictMode
    });
    await act(() => result.current.start(() => Promise.resolve({ streamId: 's1' })));
    unmount();
    expect(bridge.listeners.size).toBe(0);
  });

  it('turns a failed open into a rejection and keeps no listener', async () => {
    const { result } = renderHook(() => useKubeStream('k1', () => undefined));
    await expect(
      act(() => result.current.start(() => Promise.reject(new Error('read-only'))))
    ).rejects.toThrow('read-only');
    expect(bridge.listeners.size).toBe(0);
  });
});
