// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeObjectRef, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { useKubeObjectWatch, type KubeObjectWatchResult } from './useKubeObjectWatch';
import { readCachedObject, objectCacheKey, resetObjectViewCache } from './objectViewCache';

const objectMock = vi.fn();
const watchStartMock = vi.fn();
const watchStopMock = vi.fn();
let batchCallback: ((batch: KubeWatchBatch) => void) | null = null;

vi.mock('./kube.api', () => ({
  kubeApi: {
    object: (...args: unknown[]) => objectMock(...args),
    watchStart: (...args: unknown[]) => watchStartMock(...args),
    watchStop: (...args: unknown[]) => watchStopMock(...args),
    onWatchBatch: (cb: (batch: KubeWatchBatch) => void) => {
      batchCallback = cb;
      return () => {
        if (batchCallback === cb) batchCallback = null;
      };
    }
  }
}));

const testRef: KubeObjectRef = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name: 'my-deploy',
  namespace: 'default'
};

function Probe({
  clusterId,
  refObj,
  onState
}: {
  clusterId: string;
  refObj: KubeObjectRef;
  onState: (state: KubeObjectWatchResult) => void;
}) {
  const state = useKubeObjectWatch(clusterId, refObj);
  useEffect(() => {
    onState(state);
  }, [state, onState]);
  return null;
}

beforeEach(() => {
  resetObjectViewCache();
  objectMock.mockReset();
  watchStartMock.mockReset();
  watchStopMock.mockReset();
  batchCallback = null;

  objectMock.mockResolvedValue(
    JSON.stringify({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'my-deploy', namespace: 'default', resourceVersion: '123' },
      spec: { replicas: 3 },
      status: { readyReplicas: 3 }
    })
  );

  let watchCounter = 0;
  watchStartMock.mockImplementation(() => Promise.resolve({ watchId: `w-${++watchCounter}` }));
  watchStopMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe('useKubeObjectWatch', () => {
  it('reads the object initially and starts watching with name and withObject', async () => {
    const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

    render(
      <Probe
        clusterId="c1"
        refObj={testRef}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(objectMock).toHaveBeenCalledWith({
      id: 'c1',
      ref: testRef,
      format: 'json'
    });

    expect(watchStartMock).toHaveBeenCalledWith({
      id: 'c1',
      key: { group: 'apps', version: 'v1', resource: 'deployments' },
      namespace: 'default',
      name: 'my-deploy',
      withObject: true
    });

    expect(stateRef.current?.live).toBe(true);
    expect(stateRef.current?.object).toMatchObject({
      metadata: { name: 'my-deploy' }
    });
    expect(stateRef.current?.deleted).toBe(false);
  });

  it('updates the object when a MODIFIED watch event arrives', async () => {
    const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

    render(
      <Probe
        clusterId="c1"
        refObj={testRef}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(batchCallback).not.toBeNull();

    const updatedObject = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'my-deploy', namespace: 'default', resourceVersion: '124' },
      spec: { replicas: 5 },
      status: { readyReplicas: 4 }
    };

    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [
          {
            type: 'MODIFIED',
            ref: testRef,
            row: [],
            object: updatedObject
          }
        ]
      });
    });

    expect(stateRef.current?.object).toMatchObject({
      spec: { replicas: 5 },
      status: { readyReplicas: 4 }
    });
    expect(stateRef.current?.deleted).toBe(false);
  });

  it('marks deleted when a DELETED watch event arrives but keeps the last object', async () => {
    const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

    render(
      <Probe
        clusterId="c1"
        refObj={testRef}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [
          {
            type: 'DELETED',
            ref: testRef,
            row: []
          }
        ]
      });
    });

    expect(stateRef.current?.deleted).toBe(true);
    expect(stateRef.current?.object).not.toBeNull();
  });

  it('handles watch ended by setting live false and entering reconnecting', async () => {
    const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

    render(
      <Probe
        clusterId="c1"
        refObj={testRef}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(stateRef.current?.live).toBe(true);

    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'ended',
        reason: 'Connection closed'
      });
    });

    expect(stateRef.current?.live).toBe(false);
    expect(stateRef.current?.reconnecting).toBe(true);
    expect(stateRef.current?.error).toBe('Connection closed');
  });

  it('stops watch on unmount', async () => {
    const { unmount } = render(<Probe clusterId="c1" refObj={testRef} onState={() => undefined} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(watchStartMock).toHaveBeenCalledTimes(1);

    unmount();

    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w-1');
  });

  it('stops watch if unmounted while watchStart is in flight', async () => {
    let resolveWatchStart: ((res: { watchId: string }) => void) | null = null;
    watchStartMock.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveWatchStart = resolve;
        })
    );

    const { unmount } = render(<Probe clusterId="c1" refObj={testRef} onState={() => undefined} />);

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(watchStartMock).toHaveBeenCalledTimes(1);
    expect(resolveWatchStart).not.toBeNull();

    // Unmount before watchStart resolves
    unmount();

    // Now watchStart resolves
    await act(async () => {
      resolveWatchStart?.({ watchId: 'w-inflight' });
      await new Promise(r => setTimeout(r, 10));
    });

    // Cleanup detected it was already aborted and stopped the watch
    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w-inflight');
  });

  it('re-establishes clean watch under React StrictMode double mount', async () => {
    const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

    render(
      <StrictMode>
        <Probe
          clusterId="c1"
          refObj={testRef}
          onState={s => {
            stateRef.current = s;
          }}
        />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(stateRef.current?.live).toBe(true);
    expect(stateRef.current?.object).not.toBeNull();
    expect(stateRef.current?.deleted).toBe(false);
  });

  it('a page mounted again starts from the last object it had, loading until the fresh read replaces it', async () => {
    const seen: KubeObjectWatchResult[] = [];
    const first = render(
      <Probe clusterId="c1" refObj={testRef} onState={s => void seen.push(s)} />
    );
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });
    expect(readCachedObject(objectCacheKey('c1', testRef))?.object).toMatchObject({
      spec: { replicas: 3 }
    });
    first.unmount();

    // The cluster answers slowly this time (and with a newer object): what shows meanwhile is the remembered one.
    let answer: (json: string) => void = () => undefined;
    objectMock.mockReturnValueOnce(new Promise<string>(resolve => (answer = resolve)));
    const again: KubeObjectWatchResult[] = [];
    render(<Probe clusterId="c1" refObj={testRef} onState={s => void again.push(s)} />);
    expect(again[0].object).toMatchObject({ spec: { replicas: 3 } });
    expect(again[0].loading).toBe(true);
    expect(again.every(s => s.object !== null)).toBe(true);

    await act(async () => {
      answer(JSON.stringify({ metadata: { name: 'my-deploy' }, spec: { replicas: 9 } }));
      await new Promise(r => setTimeout(r, 20));
    });
    const last = again[again.length - 1];
    expect(last.object).toMatchObject({ spec: { replicas: 9 } });
    expect(last.loading).toBe(false);
  });

  it('an object that was deleted is not remembered', async () => {
    render(<Probe clusterId="c1" refObj={testRef} onState={() => undefined} />);
    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [{ type: 'DELETED', ref: testRef }]
      } as unknown as KubeWatchBatch);
    });
    expect(readCachedObject(objectCacheKey('c1', testRef))).toBeUndefined();
  });
  it('an object the cluster does not have is deleted, not a reason to retry', async () => {
    vi.useFakeTimers();
    try {
      objectMock.mockReset();
      objectMock.mockRejectedValue(new Error('deployments.apps "my-deploy" not found'));
      const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

      render(
        <Probe
          clusterId="c1"
          refObj={testRef}
          onState={s => {
            stateRef.current = s;
          }}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(stateRef.current?.deleted).toBe(true);
      expect(stateRef.current?.live).toBe(false);
      expect(stateRef.current?.error).toBe('');
      expect(stateRef.current?.reconnecting).toBe(false);
      expect(stateRef.current?.loading).toBe(false);

      // Nothing asks again by itself, however long the page stays open.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(objectMock).toHaveBeenCalledTimes(1);
      expect(watchStartMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a rejection that is not an Error does not crash the page or count as deleted', async () => {
    vi.useFakeTimers();
    try {
      objectMock.mockReset();
      objectMock.mockRejectedValue('the bridge answered with a bare string');
      const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

      render(
        <Probe
          clusterId="c1"
          refObj={testRef}
          onState={s => {
            stateRef.current = s;
          }}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(stateRef.current?.deleted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('another failure is still shown and retried', async () => {
    vi.useFakeTimers();
    try {
      objectMock.mockReset();
      objectMock.mockRejectedValue(new Error('The cluster did not answer in time.'));
      const stateRef: { current: KubeObjectWatchResult | null } = { current: null };

      render(
        <Probe
          clusterId="c1"
          refObj={testRef}
          onState={s => {
            stateRef.current = s;
          }}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(stateRef.current?.deleted).toBe(false);
      expect(stateRef.current?.error).toBe('The cluster did not answer in time.');
      expect(stateRef.current?.reconnecting).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
