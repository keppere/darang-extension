// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openMock = vi.fn();
const closeMock = vi.fn((_connectionId: string, _streamId: string) => Promise.resolve());
const subscribeMock = vi.fn();
const unsubscribeMock = vi.fn();
const publishMock = vi.fn();
const channelsMock = vi.fn();

interface FakePortPair {
  readonly requestId: string;
  readonly streamId: string;
  readonly workerEnd: {
    postMessage(data: unknown): void;
    acks: unknown[];
    closed: boolean;
  };
  readonly windowEnd: MessagePort;
}

const portPairs: FakePortPair[] = [];

function makeFakePortPair(requestId: string, streamId: string): FakePortPair {
  const acks: unknown[] = [];
  let onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  let closed = false;
  const workerEnd = {
    acks,
    get closed() {
      return closed;
    },
    postMessage(data: unknown) {
      if (closed) return;
      onmessage?.({ data } as MessageEvent<unknown>);
    }
  };
  const windowEnd = {
    get onmessage() {
      return onmessage;
    },
    set onmessage(fn: ((event: MessageEvent<unknown>) => void) | null) {
      onmessage = fn;
    },
    postMessage(data: unknown) {
      acks.push(data);
    },
    start() {},
    close() {
      closed = true;
    }
  } as unknown as MessagePort;
  const pair: FakePortPair = { requestId, streamId, workerEnd, windowEnd };
  portPairs.push(pair);
  return pair;
}

const pendingPairs = new Map<string, FakePortPair>();

vi.mock('./redisPubsub.api', () => ({
  redisPubSubApi: {
    open: (connectionId: string, requestId: string, database: number) =>
      openMock(connectionId, requestId, database),
    close: (connectionId: string, streamId: string) => closeMock(connectionId, streamId),
    subscribe: (...args: unknown[]) => subscribeMock(...args),
    unsubscribe: (...args: unknown[]) => unsubscribeMock(...args),
    publish: (...args: unknown[]) => publishMock(...args),
    channels: (...args: unknown[]) => channelsMock(...args)
  },
  claimPubSubPort: (requestId: string) =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        const pair = pendingPairs.get(requestId);
        if (!pair) return reject(new Error('missing fake port'));
        resolve({ port: pair.windowEnd, streamId: pair.streamId });
      }, 10);
    })
}));

const { PubSubTab } = await import('./PubSubTab');

beforeEach(() => {
  let seq = 0;
  portPairs.length = 0;
  pendingPairs.clear();
  openMock.mockReset();
  closeMock.mockReset().mockResolvedValue(undefined);
  subscribeMock.mockReset().mockResolvedValue({ channels: ['news'], patterns: [] });
  unsubscribeMock.mockReset().mockResolvedValue({ channels: [], patterns: [] });
  publishMock.mockReset().mockResolvedValue({ receivers: 1 });
  channelsMock.mockReset().mockResolvedValue({ channels: [{ name: 'news', subscribers: 1 }] });

  openMock.mockImplementation((_connId: string, requestId: string) => {
    const streamId = `stream-${++seq}`;
    const pair = makeFakePortPair(requestId, streamId);
    pendingPairs.set(requestId, pair);
    return new Promise(resolve => setTimeout(() => resolve({ streamId }), 10));
  });
});

afterEach(cleanup);

describe('PubSubTab', () => {
  it('survives React StrictMode double mount: first stream closes cleanly and second receives & acks batches even while paused', async () => {
    const { unmount } = render(
      <StrictMode>
        <PubSubTab tabId="tab-1" isActive payload={{ connectionId: 'conn-1', database: 'db0' }} />
      </StrictMode>
    );

    await act(() => new Promise(r => setTimeout(r, 40)));

    // StrictMode mounted twice: first stream closed, second stays open.
    expect(openMock).toHaveBeenCalledTimes(2);
    expect(closeMock).toHaveBeenCalledWith('conn-1', 'stream-1');
    expect(portPairs[0]?.workerEnd.closed).toBe(true);
    expect(portPairs[1]?.workerEnd.closed).toBe(false);
    expect(screen.getByTestId('redis-pubsub-status').textContent).toBe('Connected');

    const livePair = portPairs[1]!;

    // Deliver a batch on the live second stream -> rendered and acked.
    act(() => {
      livePair.workerEnd.postMessage({
        kind: 'batch',
        seq: 1,
        dropped: 2,
        items: [
          {
            channel: { bytes: 'bmV3cw==', display: 'news', isUtf8: true },
            payload: { bytes: 'aGVsbG8=', display: 'hello', isUtf8: true },
            size: 5,
            receivedAt: 1700000000000
          }
        ]
      });
    });

    expect(livePair.workerEnd.acks).toEqual([{ kind: 'ack', seq: 1 }]);
    expect(screen.getByTestId('redis-pubsub-log').textContent).toContain('hello');
    expect(screen.getByTestId('redis-pubsub-dropped').textContent).toContain('2 dropped');

    // Pause stops appending to log, but STILL acks incoming batches so worker never stalls.
    fireEvent.click(screen.getByTestId('redis-pubsub-pause'));
    act(() => {
      livePair.workerEnd.postMessage({
        kind: 'batch',
        seq: 2,
        dropped: 0,
        items: [
          {
            channel: { bytes: 'bmV3cw==', display: 'news', isUtf8: true },
            payload: { bytes: 'c2tpcHBlZA==', display: 'skipped', isUtf8: true },
            size: 7,
            receivedAt: 1700000001000
          }
        ]
      });
    });

    expect(livePair.workerEnd.acks).toEqual([
      { kind: 'ack', seq: 1 },
      { kind: 'ack', seq: 2 }
    ]);
    expect(screen.getByTestId('redis-pubsub-log').textContent).not.toContain('skipped');
    expect(screen.getByTestId('redis-pubsub-skipped').textContent).toContain('1 skipped');

    // Unmount closes the second stream's port and invokes redis:pubsub-close.
    unmount();
    expect(livePair.workerEnd.closed).toBe(true);
    expect(closeMock).toHaveBeenCalledWith('conn-1', 'stream-2');
  });
});
