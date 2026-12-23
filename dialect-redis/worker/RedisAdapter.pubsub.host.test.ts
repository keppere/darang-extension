import { describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { DialectStreamSink } from '@host/worker/dialect';
import {
  REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES,
  type RedisPubSubMessage
} from '@ext/dialect-redis/shared';
import { RedisAdapter } from './RedisAdapter';
import type {
  ManagedRedisClient,
  RedisClientFactory,
  RedisPubSubBufferListener
} from './RedisAdapter.core';

interface FakeClient extends ManagedRedisClient {
  readonly role: 'primary' | 'duplicate';
  readonly database: number;
  readonly commands: Array<ReadonlyArray<string | Buffer>>;
  readonly subscribedChannels: Map<string, RedisPubSubBufferListener>;
  readonly subscribedPatterns: Map<string, RedisPubSubBufferListener>;
  readonly unsubscribeCalls: Array<readonly string[]>;
  readonly pUnsubscribeCalls: Array<readonly string[]>;
  destroyed: boolean;
  emitChannelMessage(channel: Buffer, payload: Buffer): void;
  emitPatternMessage(pattern: string, channel: Buffer, payload: Buffer): void;
  emitError(err: unknown): void;
}

function makeFakeClient(
  role: 'primary' | 'duplicate',
  database: number,
  created: FakeClient[]
): FakeClient {
  let open = false;
  const errorListeners: Array<(err: unknown) => void> = [];
  const subscribedChannels = new Map<string, RedisPubSubBufferListener>();
  const subscribedPatterns = new Map<string, RedisPubSubBufferListener>();
  const commands: Array<ReadonlyArray<string | Buffer>> = [];
  const unsubscribeCalls: Array<readonly string[]> = [];
  const pUnsubscribeCalls: Array<readonly string[]> = [];

  const client: FakeClient = {
    role,
    database,
    commands,
    subscribedChannels,
    subscribedPatterns,
    unsubscribeCalls,
    pUnsubscribeCalls,
    destroyed: false,
    get isOpen() {
      return open;
    },
    async connect() {
      open = true;
    },
    async close() {
      open = false;
    },
    destroy() {
      open = false;
      client.destroyed = true;
    },
    async ping() {
      return 'PONG';
    },
    async info() {
      return 'redis_version:8.0.0\r\n';
    },
    async sendCommand(args) {
      commands.push(args);
      const head = String(args[0]).toUpperCase();
      if (head === 'PUBLISH') return '3';
      if (head === 'PUBSUB') {
        const sub = String(args[1]).toUpperCase();
        if (sub === 'CHANNELS') return [Buffer.from('alerts'), Buffer.from('news')];
        if (sub === 'NUMSUB') {
          const reply: Array<Buffer | string> = [];
          for (const ch of args.slice(2)) {
            const name = Buffer.isBuffer(ch) ? ch.toString('utf8') : String(ch);
            reply.push(Buffer.from(name), name === 'news' ? '2' : '1');
          }
          return reply;
        }
      }
      return 'OK';
    },
    async subscribe(channels, listener) {
      const list = Array.isArray(channels) ? channels : [channels];
      for (const ch of list) subscribedChannels.set(ch, listener);
    },
    async unsubscribe(channels) {
      const list = Array.isArray(channels) ? [...channels] : [channels];
      unsubscribeCalls.push(list);
      for (const ch of list) subscribedChannels.delete(ch);
    },
    async pSubscribe(patterns, listener) {
      const list = Array.isArray(patterns) ? patterns : [patterns];
      for (const pat of list) subscribedPatterns.set(pat, listener);
    },
    async pUnsubscribe(patterns) {
      const list = Array.isArray(patterns) ? [...patterns] : [patterns];
      pUnsubscribeCalls.push(list);
      for (const pat of list) subscribedPatterns.delete(pat);
    },
    async sSubscribe() {},
    async sUnsubscribe() {},
    duplicate(overrides) {
      return makeFakeClient('duplicate', overrides?.database ?? database, created);
    },
    on(_event, listener) {
      errorListeners.push(listener);
      return client;
    },
    emitChannelMessage(channel, payload) {
      const listener = subscribedChannels.get(channel.toString('utf8'));
      listener?.(payload, channel);
    },
    emitPatternMessage(pattern, channel, payload) {
      const listener = subscribedPatterns.get(pattern);
      listener?.(payload, channel);
    },
    emitError(err) {
      for (const listener of [...errorListeners]) listener(err);
    }
  };
  created.push(client);
  return client;
}

function makeConfig(readOnly = false): ConnectionConfig {
  return {
    id: 'conn-1',
    name: 'Redis Local',
    dialect: 'redis',
    host: '127.0.0.1',
    port: 6379,
    user: '',
    ...(readOnly ? { redisOptions: { readOnly: true } } : {})
  };
}

describe('RedisAdapter.pubsub', () => {
  it('subscribes channels & patterns, delivers binary-safe messages, unsubscribes explicitly, and destroys on close', async () => {
    const clients: FakeClient[] = [];
    const factory: RedisClientFactory = () => makeFakeClient('primary', 0, clients);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(makeConfig(), '');

    const received: Array<{ item: RedisPubSubMessage; bytes: number }> = [];
    const fail = vi.fn();
    const sink: DialectStreamSink<RedisPubSubMessage> = {
      push: (item, bytes) => received.push({ item, bytes }),
      fail
    };
    const ac = new AbortController();
    const cleanup = await adapter.openPubSubStream({ database: 0 }, sink, {
      streamId: 'stream-1',
      signal: ac.signal
    });

    // Dedicated subscriber client opened beside the primary metadata client.
    expect(clients).toHaveLength(2);
    const subscriber = clients[1];

    const subRes = await adapter.pubsubSubscribe({
      streamId: 'stream-1',
      channels: ['news', 'updates'],
      patterns: ['events:*']
    });
    expect(subRes).toEqual({ channels: ['news', 'updates'], patterns: ['events:*'] });

    // Deliver a UTF-8 channel message and a binary pattern message.
    subscriber.emitChannelMessage(Buffer.from('news'), Buffer.from('hello world'));
    subscriber.emitPatternMessage(
      'events:*',
      Buffer.from('events:bin'),
      Buffer.from([0xff, 0x00, 0xfe])
    );

    // Deliver a payload larger than 64 KiB -> truncated for display, full size kept.
    const big = Buffer.alloc(REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES + 128, 0x61);
    subscriber.emitChannelMessage(Buffer.from('news'), big);

    expect(received).toHaveLength(3);
    expect(received[0].item).toMatchObject({
      channel: { display: 'news', isUtf8: true },
      payload: { display: 'hello world', isUtf8: true },
      size: 11
    });
    expect(received[0].item.pattern).toBeUndefined();
    expect(received[1].item).toMatchObject({
      channel: { display: 'events:bin', isUtf8: true },
      pattern: { display: 'events:*', isUtf8: true },
      payload: { isUtf8: false, bytes: Buffer.from([0xff, 0x00, 0xfe]).toString('base64') },
      size: 3
    });
    expect(received[2].item).toMatchObject({
      truncated: true,
      size: REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES + 128
    });
    expect(Buffer.from(received[2].item.payload.bytes, 'base64').byteLength).toBe(
      REDIS_PUBSUB_DISPLAY_PAYLOAD_BYTES
    );

    // Explicit unsubscribe (driver rule 4: always passes explicit list).
    const afterUnsub = await adapter.pubsubUnsubscribe({
      streamId: 'stream-1',
      channels: ['updates']
    });
    expect(afterUnsub).toEqual({ channels: ['news'], patterns: ['events:*'] });
    expect(subscriber.unsubscribeCalls).toEqual([['updates']]);

    // Close unsubscribes remaining channels & patterns with explicit lists and destroys client.
    await cleanup();
    expect(subscriber.unsubscribeCalls).toEqual([['updates'], ['news']]);
    expect(subscriber.pUnsubscribeCalls).toEqual([['events:*']]);
    expect(subscriber.destroyed).toBe(true);
    expect(adapter.getTrackedClientCount()).toBe(1); // Only primary remains.
    expect(fail).not.toHaveBeenCalled();

    await adapter.disconnect();
  });

  it('runs PUBLISH and PUBSUB CHANNELS/NUMSUB on the metadata client, never the subscriber', async () => {
    const clients: FakeClient[] = [];
    const factory: RedisClientFactory = () => makeFakeClient('primary', 0, clients);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(makeConfig(), '');

    const primary = clients[0];
    const cleanup = await adapter.openPubSubStream(
      { database: 0 },
      { push: vi.fn(), fail: vi.fn() },
      { streamId: 's1', signal: new AbortController().signal }
    );
    const subscriber = clients[1];

    const pub = await adapter.pubsubPublish({
      database: 0,
      channel: 'news',
      payload: 'hi'
    });
    expect(pub).toEqual({ receivers: 3 });

    const list = await adapter.pubsubChannels({ database: 0, pattern: '*' });
    expect(list).toEqual({
      channels: [
        { name: 'alerts', subscribers: 1 },
        { name: 'news', subscribers: 2 }
      ]
    });

    // Subscriber ran zero normal commands; primary metadata client ran PUBLISH + PUBSUB.
    expect(subscriber.commands).toHaveLength(0);
    expect(primary.commands.map(c => String(c[0]))).toEqual(['PUBLISH', 'PUBSUB', 'PUBSUB']);

    await cleanup();
    await adapter.disconnect();
  });

  it('allows SUBSCRIBE/PUBSUB on a read-only connection but refuses PUBLISH with REDIS_READ_ONLY', async () => {
    const clients: FakeClient[] = [];
    const factory: RedisClientFactory = () => makeFakeClient('primary', 0, clients);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(makeConfig(true), '');

    const cleanup = await adapter.openPubSubStream(
      { database: 0 },
      { push: vi.fn(), fail: vi.fn() },
      { streamId: 's1', signal: new AbortController().signal }
    );

    await expect(
      adapter.pubsubSubscribe({ streamId: 's1', channels: ['news'], patterns: ['p:*'] })
    ).resolves.toEqual({ channels: ['news'], patterns: ['p:*'] });

    await expect(adapter.pubsubChannels({ database: 0 })).resolves.toMatchObject({
      channels: expect.any(Array)
    });

    await expect(
      adapter.pubsubPublish({ database: 0, channel: 'news', payload: 'blocked' })
    ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

    await cleanup();
    await adapter.disconnect();
  });

  it('calls sink.fail when the subscriber client emits an error', async () => {
    const clients: FakeClient[] = [];
    const factory: RedisClientFactory = () => makeFakeClient('primary', 0, clients);
    const adapter = new RedisAdapter(factory);
    await adapter.connect(makeConfig(), '');

    const fail = vi.fn();
    const cleanup = await adapter.openPubSubStream(
      { database: 0 },
      { push: vi.fn(), fail },
      { streamId: 's1', signal: new AbortController().signal }
    );

    clients[1].emitError(new Error('NOPERM no access'));
    expect(fail).toHaveBeenCalledTimes(1);
    expect(fail.mock.calls[0]?.[0]).toMatchObject({ code: 'NOPERM' });

    await cleanup();
    await adapter.disconnect();
  });
});
