// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REDIS_KEY_TYPES_MAX,
  type RedisBytes,
  type RedisKeyInfo,
  type RedisValuePage
} from '@ext/dialect-redis/shared/redisKeys';

const invokeMock = vi.fn();

vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (...args: unknown[]) => invokeMock(...args)
}));

const { useRedisKeyScan, useRedisKeyTypes } = await import('./useRedisKeyScan');
const { useRedisKeyValue } = await import('./useRedisKeyValue');
const { RedisKeyTreePane } = await import('./RedisKeyTreePane');

function keyBytes(label: string): RedisBytes {
  return {
    bytes: Buffer.from(label, 'utf8').toString('base64'),
    display: label,
    isUtf8: true
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

function ScanProbe({ onState }: { onState: (status: string, count: number) => void }) {
  const { state } = useRedisKeyScan('conn-1', 0);
  onState(state.status, state.keyCount);
  return null;
}

function ValueProbe({
  selected,
  onState
}: {
  selected: RedisBytes | null;
  onState: (status: string, value: string | null) => void;
}) {
  const { state } = useRedisKeyValue('conn-1', 0, selected);
  onState(state.status, state.value?.type === 'string' ? state.value.value.display : null);
  return null;
}

beforeEach(() => {
  invokeMock.mockReset();
});

afterEach(cleanup);

describe('useRedisKeyScan (StrictMode)', () => {
  it('cancels the first mount scan and completes the second mount scan cleanly', async () => {
    const scanCalls: Array<{ requestId?: string }> = [];
    const cancels: Array<{ requestId?: string }> = [];
    const first = deferred<{
      keys: RedisBytes[];
      cursor: Record<string, string>;
      done: boolean;
      scanCalls: number;
    }>();

    invokeMock.mockImplementation((channel: string, req: { requestId?: string }) => {
      if (channel === 'redis:cancel') {
        cancels.push(req);
        return Promise.resolve(true);
      }
      if (channel === 'redis:scan-keys') {
        scanCalls.push(req);
        if (scanCalls.length === 1) return first.promise;
        return Promise.resolve({
          keys: [keyBytes('a:1'), keyBytes('a:2')],
          cursor: {},
          done: true,
          scanCalls: 1
        });
      }
      return Promise.resolve([]);
    });

    const seen: Array<[string, number]> = [];
    render(
      <StrictMode>
        <ScanProbe onState={(status, count) => seen.push([status, count])} />
      </StrictMode>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(scanCalls).toHaveLength(2);
    expect(cancels).toEqual([expect.objectContaining({ requestId: scanCalls[0].requestId })]);
    expect(seen.at(-1)).toEqual(['done', 2]);

    // Late resolution of mount 1 must not clobber the settled state.
    await act(async () => {
      first.resolve({ keys: [keyBytes('stale')], cursor: {}, done: true, scanCalls: 1 });
      await Promise.resolve();
    });
    expect(seen.at(-1)).toEqual(['done', 2]);
  });
});

describe('useRedisKeyValue (stale selection)', () => {
  it('never lets a slow response for an earlier key overwrite the newly selected key', async () => {
    const infoA = deferred<RedisKeyInfo>();
    const infoB = deferred<RedisKeyInfo>();
    const valB = deferred<RedisValuePage>();
    const keyA = keyBytes('key-a');
    const keyB = keyBytes('key-b');

    invokeMock.mockImplementation((channel: string, req: { key?: string }) => {
      if (channel === 'redis:cancel') return Promise.resolve(true);
      if (channel === 'redis:key-info')
        return req.key === keyA.bytes ? infoA.promise : infoB.promise;
      if (channel === 'redis:read-value') {
        if (req.key === keyA.bytes) {
          return Promise.resolve({
            type: 'string',
            value: keyBytes('VALUE-A'),
            totalBytes: '7',
            truncated: false
          });
        }
        return valB.promise;
      }
      return Promise.resolve(null);
    });

    const seen: Array<[string, string | null]> = [];
    const { rerender } = render(
      <ValueProbe selected={keyA} onState={(s, v) => seen.push([s, v])} />
    );

    rerender(<ValueProbe selected={keyB} onState={(s, v) => seen.push([s, v])} />);

    await act(async () => {
      infoB.resolve({
        type: 'string',
        ttlMs: '-1',
        memoryBytes: '64',
        encoding: 'embstr',
        length: '7'
      });
      valB.resolve({
        type: 'string',
        value: keyBytes('VALUE-B'),
        totalBytes: '7',
        truncated: false
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(seen.at(-1)).toEqual(['ready', 'VALUE-B']);

    // Key A arrives late — must be completely ignored.
    await act(async () => {
      infoA.resolve({
        type: 'string',
        ttlMs: '-1',
        memoryBytes: '64',
        encoding: 'embstr',
        length: '7'
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(seen.at(-1)).toEqual(['ready', 'VALUE-B']);
  });
});

function RefreshProbe() {
  const { state, startScan, loadMore, retry } = useRedisKeyScan('conn-1', 0);
  return (
    <RedisKeyTreePane
      scanState={state}
      rows={[]}
      keyTypes={{}}
      selectedKeyBytes={null}
      delimiter=":"
      isVisible
      onApplyFilter={next => startScan(next)}
      onDelimiterChange={vi.fn()}
      onLoadMore={loadMore}
      onRetry={retry}
      onToggleFolder={vi.fn()}
      onSelectKey={vi.fn()}
      onKeyVisible={vi.fn()}
    />
  );
}

describe('RedisKeyTreePane refresh', () => {
  it('issues exactly one scan call with the current pattern draft when Refresh is clicked', async () => {
    invokeMock.mockImplementation((channel: string) => {
      if (channel === 'redis:scan-keys') {
        return Promise.resolve({ keys: [], cursor: {}, done: true, scanCalls: 1 });
      }
      return Promise.resolve(true);
    });

    render(<RefreshProbe />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    invokeMock.mockClear();
    fireEvent.change(screen.getByTestId('redis-keys-pattern'), { target: { value: 'sess' } });
    fireEvent.click(screen.getByTestId('redis-keys-refresh'));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const scans = invokeMock.mock.calls.filter(([channel]) => channel === 'redis:scan-keys');
    expect(scans).toHaveLength(1);
    expect(scans[0][1]).toMatchObject({ match: '*sess*' });
  });
});

function KeyTypesProbe({
  batch,
  onTypes
}: {
  batch: RedisBytes[];
  onTypes: (types: Readonly<Record<string, string>>) => void;
}) {
  const { keyTypes, reportVisibleKey } = useRedisKeyTypes('conn-1', 0, 1);
  useEffect(() => {
    for (const key of batch) reportVisibleKey(key);
  }, [batch, reportVisibleKey]);
  useEffect(() => {
    onTypes(keyTypes);
  }, [keyTypes, onTypes]);
  return null;
}

describe('useRedisKeyTypes', () => {
  it('batches viewport-reported keys per frame in chunks of REDIS_KEY_TYPES_MAX including past 1000', async () => {
    const requestedBatches: string[][] = [];
    invokeMock.mockImplementation((channel: string, req: { keys?: string[] }) => {
      if (channel === 'redis:key-types' && req.keys) {
        requestedBatches.push(req.keys);
        return Promise.resolve(req.keys.map(() => 'string'));
      }
      return Promise.resolve(true);
    });

    const keys = Array.from({ length: REDIS_KEY_TYPES_MAX + 5 }, (_, i) => keyBytes(`k:${i}`));
    const latest: Readonly<Record<string, string>>[] = [];

    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const frameQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = cb => {
      frameQueue.push(cb);
      return frameQueue.length;
    };
    window.cancelAnimationFrame = () => {
      frameQueue.length = 0;
    };

    try {
      render(<KeyTypesProbe batch={keys} onTypes={t => latest.push(t)} />);

      // Frame 1: first REDIS_KEY_TYPES_MAX keys.
      await act(async () => {
        const cbs = frameQueue.splice(0, frameQueue.length);
        for (const cb of cbs) cb(0);
        await Promise.resolve();
        await Promise.resolve();
      });

      // Frame 2: remaining 5 keys beyond 1000.
      await act(async () => {
        const cbs = frameQueue.splice(0, frameQueue.length);
        for (const cb of cbs) cb(16);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(requestedBatches.map(b => b.length)).toEqual([REDIS_KEY_TYPES_MAX, 5]);
      const finalTypes = latest.at(-1) ?? {};
      expect(finalTypes[keys[REDIS_KEY_TYPES_MAX + 4].bytes]).toBe('string');
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });
});
