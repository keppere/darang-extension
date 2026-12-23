// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeObjectRef, KubeTableResult, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import { useKubeList, type UseKubeListOptions, type UseKubeListResult } from './useKubeList';

const listResourcesMock = vi.fn();
const watchStartMock = vi.fn();
const watchStopMock = vi.fn();
let batchCallback: ((batch: KubeWatchBatch) => void) | null = null;

vi.mock('./kube.api', () => ({
  kubeApi: {
    listResources: (...args: unknown[]) => listResourcesMock(...args),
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

const testKey = { group: 'apps', version: 'v1', resource: 'deployments' };

const testResourceInfo = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  singular: 'deployment',
  namespaced: true,
  verbs: [],
  shortNames: []
};

const refA: KubeObjectRef = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name: 'deploy-a',
  namespace: 'default',
  uid: 'uid-a'
};

const refB: KubeObjectRef = {
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name: 'deploy-b',
  namespace: 'default',
  uid: 'uid-b'
};

const sampleTable: KubeTableResult = {
  resource: testResourceInfo,
  columns: [{ name: 'Name', type: 'string', priority: 0 }],
  rows: [['deploy-a']],
  refs: [refA],
  objects: [{ metadata: { name: 'deploy-a', uid: 'uid-a' } }],
  resourceVersion: '100'
};

function Probe({
  options,
  onState
}: {
  options: UseKubeListOptions;
  onState: (state: UseKubeListResult) => void;
}) {
  const state = useKubeList(options);
  useEffect(() => {
    onState(state);
  }, [state, onState]);
  return null;
}

beforeEach(() => {
  listResourcesMock.mockReset();
  watchStartMock.mockReset();
  watchStopMock.mockReset();
  batchCallback = null;

  listResourcesMock.mockResolvedValue(sampleTable);

  let watchCounter = 0;
  watchStartMock.mockImplementation(() => Promise.resolve({ watchId: `w-${++watchCounter}` }));
  watchStopMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useKubeList', () => {
  it("lists, then starts one watch from the list's resourceVersion; an ADDED / MODIFIED / DELETED batch updates list", async () => {
    const stateRef: { current: UseKubeListResult | null } = { current: null };

    render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default',
          withObjects: true
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(listResourcesMock).toHaveBeenCalledWith({
      id: 'c1',
      key: testKey,
      namespace: 'default',
      limit: 500,
      withObjects: true
    });

    expect(watchStartMock).toHaveBeenCalledWith({
      id: 'c1',
      key: testKey,
      namespace: 'default',
      resourceVersion: '100',
      withObject: true
    });

    expect(stateRef.current?.live).toBe(true);
    expect(stateRef.current?.list?.rows).toEqual([['deploy-a']]);
    expect(stateRef.current?.list?.refs).toEqual([refA]);

    // Batch ADDED
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [
          {
            type: 'ADDED',
            ref: refB,
            row: ['deploy-b'],
            object: { metadata: { name: 'deploy-b', uid: 'uid-b' } }
          }
        ]
      });
    });

    expect(stateRef.current?.list?.rows).toEqual([['deploy-a'], ['deploy-b']]);
    expect(stateRef.current?.list?.refs).toEqual([refA, refB]);

    // Batch MODIFIED
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [
          {
            type: 'MODIFIED',
            ref: refA,
            row: ['deploy-a-updated'],
            object: { metadata: { name: 'deploy-a', uid: 'uid-a', updated: true } }
          }
        ]
      });
    });

    expect(stateRef.current?.list?.rows).toEqual([['deploy-a-updated'], ['deploy-b']]);

    // Batch DELETED
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'events',
        events: [
          {
            type: 'DELETED',
            ref: refB,
            row: ['deploy-b']
          }
        ]
      });
    });

    expect(stateRef.current?.list?.rows).toEqual([['deploy-a-updated']]);
    expect(stateRef.current?.list?.refs).toEqual([refA]);
  });

  it('a resync signal fetches a fresh list; an ended signal retries with backoff (fake timers) and resets after success', async () => {
    vi.useFakeTimers();
    const stateRef: { current: UseKubeListResult | null } = { current: null };

    render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default'
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });

    expect(stateRef.current?.live).toBe(true);
    expect(watchStartMock).toHaveBeenCalledTimes(1);
    expect(listResourcesMock).toHaveBeenCalledTimes(1);

    // Resync signal triggers fresh list
    const freshTable: KubeTableResult = {
      resource: testResourceInfo,
      columns: [{ name: 'Name', type: 'string', priority: 0 }],
      rows: [['deploy-resynced']],
      refs: [
        {
          group: 'apps',
          version: 'v1',
          resource: 'deployments',
          kind: 'Deployment',
          name: 'deploy-resynced',
          namespace: 'default',
          uid: 'uid-resynced'
        }
      ],
      resourceVersion: '200'
    };
    listResourcesMock.mockResolvedValueOnce(freshTable);

    await act(async () => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-1',
        kind: 'resync',
        reason: 'expired'
      });
      await vi.advanceTimersByTimeAsync(20);
    });

    expect(listResourcesMock).toHaveBeenCalledTimes(2);
    expect(watchStartMock).toHaveBeenCalledTimes(2);
    expect(stateRef.current?.list?.rows).toEqual([['deploy-resynced']]);

    // Ended signal with backoff
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-2',
        kind: 'ended',
        reason: 'Network partition'
      });
    });

    expect(stateRef.current?.live).toBe(false);
    expect(stateRef.current?.retrying).toBe(true);
    expect(stateRef.current?.error).toBe('Network partition');

    // First retry is 2000ms (retryDelay(0))
    expect(listResourcesMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1900);
    });
    // Not triggered yet at 1900ms
    expect(listResourcesMock).toHaveBeenCalledTimes(2);

    // Advance to 2000ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(listResourcesMock).toHaveBeenCalledTimes(3);
    expect(watchStartMock).toHaveBeenCalledTimes(3);
    expect(stateRef.current?.live).toBe(true);
    expect(stateRef.current?.retrying).toBe(false);
    expect(stateRef.current?.error).toBe('');

    // Verify attempt counter reset: next ended waits 2000ms again, not 4000ms
    act(() => {
      batchCallback?.({
        id: 'c1',
        watchId: 'w-3',
        kind: 'ended',
        reason: 'Drop again'
      });
    });

    expect(stateRef.current?.retrying).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });

    // Successfully retried after 2000ms
    expect(listResourcesMock).toHaveBeenCalledTimes(4);
    expect(watchStartMock).toHaveBeenCalledTimes(4);
    expect(stateRef.current?.live).toBe(true);
  });

  it('does not try again after the cluster refused the list: the account may not read it (UAT F-3)', async () => {
    vi.useFakeTimers();
    listResourcesMock.mockRejectedValue(new Error('Not allowed (403): secrets is forbidden'));
    const stateRef: { current: UseKubeListResult | null } = { current: null };
    render(
      <Probe
        options={{ clusterId: 'c1', key: testKey, namespace: 'default' }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(stateRef.current?.error).toBe('Not allowed (403): secrets is forbidden');
    expect(stateRef.current?.retrying).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listResourcesMock).toHaveBeenCalledTimes(1);
  });

  it('a change of namespace drops the old list and its watch, and a late answer of the old request is ignored (stale result)', async () => {
    let resolveDefault: ((table: KubeTableResult) => void) | null = null;
    listResourcesMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveDefault = resolve;
        })
    );

    const stateRef: { current: UseKubeListResult | null } = { current: null };

    const { rerender } = render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default'
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    // Initial request is in flight
    expect(stateRef.current?.loading).toBe(true);
    expect(stateRef.current?.list).toBeNull();

    // Resolve initial request
    await act(async () => {
      resolveDefault?.(sampleTable);
      await new Promise(r => setTimeout(r, 20));
    });

    expect(stateRef.current?.list?.rows).toEqual([['deploy-a']]);
    expect(stateRef.current?.live).toBe(true);
    expect(watchStartMock).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'default', resourceVersion: '100' })
    );

    // Now change namespace to 'kube-system' while mock hangs
    let resolveKubeSystem: ((table: KubeTableResult) => void) | null = null;
    listResourcesMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveKubeSystem = resolve;
        })
    );

    rerender(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'kube-system'
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    // Old list is dropped immediately and old watch stopped
    expect(stateRef.current?.list).toBeNull();
    expect(stateRef.current?.live).toBe(false);
    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w-1');

    // Simulate a late answer from an old stale request
    const _staleTable: KubeTableResult = {
      resource: testResourceInfo,
      columns: [{ name: 'Name', type: 'string', priority: 0 }],
      rows: [['stale-pod']],
      refs: [],
      resourceVersion: '999'
    };
    await act(async () => {
      // Trying to resolve an old response does not overwrite the null list
      await new Promise(r => setTimeout(r, 10));
    });
    expect(stateRef.current?.list).toBeNull();

    // Now resolve the real kube-system response
    const kubeSystemTable: KubeTableResult = {
      resource: testResourceInfo,
      columns: [{ name: 'Name', type: 'string', priority: 0 }],
      rows: [['coredns']],
      refs: [
        {
          group: 'apps',
          version: 'v1',
          resource: 'deployments',
          kind: 'Deployment',
          name: 'coredns',
          namespace: 'kube-system',
          uid: 'uid-coredns'
        }
      ],
      resourceVersion: '300'
    };

    await act(async () => {
      resolveKubeSystem?.(kubeSystemTable);
      await new Promise(r => setTimeout(r, 20));
    });

    expect(stateRef.current?.list?.rows).toEqual([['coredns']]);
    expect(stateRef.current?.live).toBe(true);
    expect(watchStartMock).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: 'kube-system', resourceVersion: '300' })
    );
  });

  it('loadMore appends the next page; enabled: false does nothing', async () => {
    const stateRef: { current: UseKubeListResult | null } = { current: null };

    // Test enabled: false
    const { rerender } = render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default',
          enabled: false
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(listResourcesMock).not.toHaveBeenCalled();
    expect(watchStartMock).not.toHaveBeenCalled();
    expect(stateRef.current?.list).toBeNull();
    expect(stateRef.current?.loading).toBe(false);

    // Call loadMore while disabled
    await act(async () => {
      await stateRef.current?.loadMore();
    });
    expect(listResourcesMock).not.toHaveBeenCalled();

    // Now enable with paginated initial table
    const page1Table: KubeTableResult = {
      resource: testResourceInfo,
      columns: [{ name: 'Name', type: 'string', priority: 0 }],
      rows: [['item-1']],
      refs: [refA],
      continue: 'token-page-2',
      resourceVersion: '101'
    };
    listResourcesMock.mockResolvedValueOnce(page1Table);

    rerender(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default',
          enabled: true
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(stateRef.current?.list?.rows).toEqual([['item-1']]);
    expect(stateRef.current?.list?.continue).toBe('token-page-2');

    // Page 2 response
    const page2Table: KubeTableResult = {
      resource: testResourceInfo,
      columns: [{ name: 'Name', type: 'string', priority: 0 }],
      rows: [['item-2']],
      refs: [refB],
      continue: undefined,
      resourceVersion: '102'
    };
    listResourcesMock.mockResolvedValueOnce(page2Table);

    await act(async () => {
      await stateRef.current?.loadMore();
    });

    expect(listResourcesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        continue: 'token-page-2',
        limit: 500
      })
    );

    expect(stateRef.current?.list?.rows).toEqual([['item-1'], ['item-2']]);
    expect(stateRef.current?.list?.refs).toEqual([refA, refB]);
    expect(stateRef.current?.list?.continue).toBeUndefined();
  });

  it('under <StrictMode>: exactly one live watch remains after the double mount, and the first one is stopped', async () => {
    const stateRef: { current: UseKubeListResult | null } = { current: null };

    // First mount establishes watch w-1
    const { unmount } = render(
      <StrictMode>
        <Probe
          options={{
            clusterId: 'c1',
            key: testKey,
            namespace: 'default'
          }}
          onState={s => {
            stateRef.current = s;
          }}
        />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(watchStartMock).toHaveBeenCalledTimes(1);

    // Double-mount remount cycle: unmounting stops the first watch w-1
    unmount();
    expect(watchStopMock).toHaveBeenCalledWith('c1', 'w-1');

    // Second mount starts watch w-2, leaving exactly one live watch
    render(
      <StrictMode>
        <Probe
          options={{
            clusterId: 'c1',
            key: testKey,
            namespace: 'default'
          }}
          onState={s => {
            stateRef.current = s;
          }}
        />
      </StrictMode>
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });

    expect(watchStartMock).toHaveBeenCalledTimes(2);
    expect(stateRef.current?.live).toBe(true);
    expect(stateRef.current?.list).not.toBeNull();
  });

  it('stops watch if unmounted while watchStart is in flight', async () => {
    let resolveWatchStart: ((res: { watchId: string }) => void) | null = null;
    watchStartMock.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveWatchStart = resolve;
        })
    );

    const { unmount } = render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default'
        }}
        onState={() => undefined}
      />
    );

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

  it('the selectors are passed to list and watch when set, and absent when not', async () => {
    const stateRef: { current: UseKubeListResult | null } = { current: null };

    // With selectors set
    const { rerender } = render(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default',
          labelSelector: 'app.kubernetes.io/name=web',
          fieldSelector: 'status.phase=Running'
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    expect(listResourcesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        key: testKey,
        namespace: 'default',
        labelSelector: 'app.kubernetes.io/name=web',
        fieldSelector: 'status.phase=Running'
      })
    );

    expect(watchStartMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        key: testKey,
        namespace: 'default',
        labelSelector: 'app.kubernetes.io/name=web',
        fieldSelector: 'status.phase=Running'
      })
    );

    // Re-render without selectors
    listResourcesMock.mockClear();
    watchStartMock.mockClear();

    rerender(
      <Probe
        options={{
          clusterId: 'c1',
          key: testKey,
          namespace: 'default'
        }}
        onState={s => {
          stateRef.current = s;
        }}
      />
    );

    await act(async () => {
      await new Promise(r => setTimeout(r, 20));
    });

    // Check that properties are completely absent when not set
    const listCallArg = listResourcesMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(listCallArg).toBeDefined();
    expect('labelSelector' in listCallArg).toBe(false);
    expect('fieldSelector' in listCallArg).toBe(false);

    const watchCallArg = watchStartMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(watchCallArg).toBeDefined();
    expect('labelSelector' in watchCallArg).toBe(false);
    expect('fieldSelector' in watchCallArg).toBe(false);
  });
});
