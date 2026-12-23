import { describe, expect, it, vi } from 'vitest';
import type { MainContext } from '@host/main/lifecycle';
import { registerRedisHandlers } from './handlers';

type Handler = (req: unknown, event?: unknown) => Promise<unknown>;

function activate(
  callOp: ReturnType<typeof vi.fn>,
  openStream: ReturnType<typeof vi.fn> = vi.fn(),
  closeStream: ReturnType<typeof vi.fn> = vi.fn()
) {
  const handlers = new Map<string, Handler>();
  const ctx = {
    ipc: {
      handle: (channel: string, handler: Handler) => {
        handlers.set(channel, handler);
        return { dispose: () => undefined };
      }
    },
    dialects: { callOp, openStream, closeStream }
  } as unknown as MainContext;
  registerRedisHandlers(ctx);
  return (channel: string, req: unknown, event: unknown = { sender: { id: 1 } }) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(req, event);
  };
}

describe('Redis IPC handlers', () => {
  it('validates the request and runs the matching op on that connection, without the IPC fields', async () => {
    const callOp = vi.fn(async () => ({ keys: [], cursor: {}, done: true, scanCalls: 1 }));
    const invoke = activate(callOp);

    await invoke('redis:scan-keys', { connectionId: 'c1', database: 0, match: 'a*' });

    expect(callOp).toHaveBeenCalledWith('c1', 'redis.scanKeys', { database: 0, match: 'a*' });
  });

  it('refuses an invalid request before reaching the worker', async () => {
    const callOp = vi.fn();
    const invoke = activate(callOp);

    await expect(
      invoke('redis:key-info', { connectionId: 'c1', database: 0, key: '%%' })
    ).rejects.toThrow(/base64/);
    await expect(invoke('redis:key-info', { database: 0, key: 'YQ==' })).rejects.toThrow(
      /connectionId/
    );
    expect(callOp).not.toHaveBeenCalled();
  });

  it('redis:cancel aborts the call started with that requestId on that connection only', async () => {
    let seenSignal: AbortSignal | undefined;
    const callOp = vi.fn(
      (_id: string, _op: string, _req: unknown, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          seenSignal = options?.signal;
          seenSignal?.addEventListener('abort', () => reject(new Error('Canceled.')));
        })
    );
    const invoke = activate(callOp);

    const scan = invoke('redis:scan-keys', { connectionId: 'c1', requestId: 'r1', database: 0 });
    await expect(invoke('redis:cancel', { connectionId: 'c2', requestId: 'r1' })).resolves.toBe(
      false
    );
    await expect(invoke('redis:cancel', { connectionId: 'c1', requestId: 'r1' })).resolves.toBe(
      true
    );
    await expect(scan).rejects.toThrow('Canceled.');
    expect(seenSignal?.aborted).toBe(true);
    await expect(invoke('redis:cancel', { connectionId: 'c1', requestId: 'r1' })).resolves.toBe(
      false
    );
  });

  it('refuses a requestId already running on that connection, and empty or long ids', async () => {
    const callOp = vi.fn(() => new Promise(() => undefined));
    const invoke = activate(callOp);
    void invoke('redis:scan-keys', { connectionId: 'c1', requestId: 'r1', database: 0 });

    await expect(
      invoke('redis:scan-keys', { connectionId: 'c1', requestId: 'r1', database: 0 })
    ).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(
      invoke('redis:scan-keys', { connectionId: 'c1', requestId: '', database: 0 })
    ).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(
      invoke('redis:cancel', { connectionId: 'c1', requestId: 'x'.repeat(129) })
    ).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(invoke('redis:cancel', { requestId: 'r1' })).rejects.toMatchObject({
      code: 'EINVAL'
    });
  });

  it('opens and closes Pub/Sub streams via ctx.dialects.openStream / closeStream and validates control ops', async () => {
    const callOp = vi.fn(async () => ({ receivers: 2 }));
    const openStream = vi.fn(async () => ({ streamId: 'stream-42' }));
    const closeStream = vi.fn(async () => undefined);
    const invoke = activate(callOp, openStream, closeStream);
    const sender = { id: 9 };

    await expect(
      invoke(
        'redis:pubsub-open',
        { connectionId: 'c1', requestId: 'req-1', database: 0 },
        { sender }
      )
    ).resolves.toEqual({ streamId: 'stream-42' });
    expect(openStream).toHaveBeenCalledWith(
      'c1',
      'redis.pubsub',
      { database: 0 },
      {
        owner: sender,
        portEvent: 'redis:pubsub-port',
        requestId: 'req-1',
        signal: expect.any(AbortSignal)
      }
    );

    await invoke('redis:pubsub-close', { connectionId: 'c1', streamId: 'stream-42' });
    expect(closeStream).toHaveBeenCalledWith('stream-42');

    await invoke('redis:pubsub-subscribe', {
      connectionId: 'c1',
      streamId: 'stream-42',
      channels: ['news']
    });
    expect(callOp).toHaveBeenCalledWith('c1', 'redis.pubsubSubscribe', {
      streamId: 'stream-42',
      channels: ['news']
    });

    await invoke('redis:pubsub-publish', {
      connectionId: 'c1',
      database: 0,
      channel: 'news',
      payload: 'hello'
    });
    expect(callOp).toHaveBeenCalledWith('c1', 'redis.pubsubPublish', {
      database: 0,
      channel: 'news',
      payload: 'hello'
    });

    // Invalid publish rejected before reaching worker.
    callOp.mockClear();
    await expect(
      invoke('redis:pubsub-publish', {
        connectionId: 'c1',
        database: 0,
        channel: '',
        payload: 'hello'
      })
    ).rejects.toMatchObject({ code: 'EINVAL' });
    expect(callOp).not.toHaveBeenCalled();
  });
});
