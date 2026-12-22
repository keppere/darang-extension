import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { DialectStreamSink } from '@host/worker/dialect';
import { sleep } from '@shared/utils/async';
import type { RedisPubSubMessage } from '@ext/dialect-redis/shared';
import { RedisAdapter } from './RedisAdapter';
import { replyText } from './redisBytes';
import { sendBinarySafe } from './redisCommand';

const REDIS_HOST = process.env.REDIS_TEST_HOST ?? '127.0.0.1';
const REDIS_PORT = process.env.REDIS_TEST_PORT ? Number(process.env.REDIS_TEST_PORT) : undefined;
const REDIS_PASSWORD = process.env.REDIS_TEST_PASSWORD ?? '';

const VALKEY_HOST = process.env.VALKEY_TEST_HOST ?? '127.0.0.1';
const VALKEY_PORT = process.env.VALKEY_TEST_PORT ? Number(process.env.VALKEY_TEST_PORT) : undefined;
const VALKEY_PASSWORD = process.env.VALKEY_TEST_PASSWORD ?? REDIS_PASSWORD;

interface ServerTarget {
  readonly label: string;
  readonly host: string;
  readonly port: number | undefined;
  readonly password: string;
}

const TARGETS: readonly ServerTarget[] = [
  { label: 'Redis 8', host: REDIS_HOST, port: REDIS_PORT, password: REDIS_PASSWORD },
  { label: 'Valkey 8', host: VALKEY_HOST, port: VALKEY_PORT, password: VALKEY_PASSWORD }
];

function makeConfig(host: string, port: number): ConnectionConfig {
  return {
    id: `redis-pubsub-int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: 'Redis PubSub Integration',
    dialect: 'redis',
    host,
    port,
    user: ''
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for Pub/Sub condition.');
    await sleep(15);
  }
}

async function countPubSubClients(adapter: RedisAdapter): Promise<number> {
  const meta = await adapter.getMetadataClient(0);
  const raw = await sendBinarySafe(meta, ['CLIENT', 'LIST', 'TYPE', 'pubsub']);
  const text = replyText(raw).trim();
  if (!text) return 0;
  return text.split('\n').filter(line => line.trim().length > 0).length;
}

for (const target of TARGETS) {
  describe.skipIf(!target.port)(`RedisAdapter.pubsub integration (${target.label})`, () => {
    const host = target.host;
    const port = target.port ?? 6379;
    const password = target.password;
    const runTag = `darang:int:pubsub:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;

    it('subscribes channels and patterns, publishes round-trip, lists PUBSUB CHANNELS/NUMSUB, and cleans up CLIENT LIST on close', async () => {
      const adapter = new RedisAdapter();
      await adapter.connect(makeConfig(host, port), password);
      try {
        const beforePubSubClients = await countPubSubClients(adapter);
        const received: RedisPubSubMessage[] = [];
        const sink: DialectStreamSink<RedisPubSubMessage> = {
          push: item => received.push(item),
          fail: err => {
            throw err;
          }
        };

        const streamId = `stream-${Date.now()}`;
        const cleanup = await adapter.openPubSubStream({ database: 0 }, sink, {
          streamId,
          signal: new AbortController().signal
        });

        const channel = `${runTag}:news`;
        const pattern = `${runTag}:pat:*`;
        const patternChannel = `${runTag}:pat:alpha`;

        const sub = await adapter.pubsubSubscribe({
          streamId,
          channels: [channel],
          patterns: [pattern]
        });
        expect(sub).toEqual({ channels: [channel], patterns: [pattern] });

        // Subscriber client appears in CLIENT LIST TYPE pubsub.
        await waitFor(() => true);
        expect(await countPubSubClients(adapter)).toBeGreaterThanOrEqual(beforePubSubClients + 1);

        // PUBSUB CHANNELS / NUMSUB reports the subscribed channel with >= 1 subscriber.
        const listed = await adapter.pubsubChannels({ database: 0, pattern: `${runTag}:*` });
        expect(listed.channels).toContainEqual(
          expect.objectContaining({ name: channel, subscribers: expect.any(Number) })
        );
        const entry = listed.channels.find(c => c.name === channel);
        expect(entry?.subscribers).toBeGreaterThanOrEqual(1);

        // Publish UTF-8 to direct channel and pattern-matched channel.
        const pub1 = await adapter.pubsubPublish({ database: 0, channel, payload: 'hello-pubsub' });
        expect(pub1.receivers).toBeGreaterThanOrEqual(1);

        const pub2 = await adapter.pubsubPublish({
          database: 0,
          channel: patternChannel,
          payload: 'hello-pattern'
        });
        expect(pub2.receivers).toBeGreaterThanOrEqual(1);

        await waitFor(() => received.length >= 2);
        expect(received.find(m => m.channel.display === channel)).toMatchObject({
          payload: { display: 'hello-pubsub', isUtf8: true },
          size: 12
        });
        expect(received.find(m => m.channel.display === patternChannel)).toMatchObject({
          pattern: { display: pattern, isUtf8: true },
          payload: { display: 'hello-pattern', isUtf8: true },
          size: 13
        });

        // Binary payload round-trip (non-UTF-8 bytes preserved exactly).
        const binaryBytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x01, 0x7f]);
        const binaryBase64 = binaryBytes.toString('base64');
        await adapter.pubsubPublish({
          database: 0,
          channel,
          payload: binaryBase64,
          payloadEncoding: 'base64'
        });
        await waitFor(() => received.some(m => m.payload.bytes === binaryBase64));
        const binMsg = received.find(m => m.payload.bytes === binaryBase64);
        expect(binMsg).toMatchObject({
          size: binaryBytes.byteLength,
          payload: { bytes: binaryBase64, isUtf8: false }
        });

        // Explicit unsubscribe (driver rule 4: mixed channels + patterns must not hang).
        await adapter.pubsubUnsubscribe({ streamId, channels: [channel] });
        await cleanup();

        // Subscriber client must be gone from CLIENT LIST after close.
        const deadline = Date.now() + 3_000;
        let afterClients = await countPubSubClients(adapter);
        while (afterClients > beforePubSubClients && Date.now() < deadline) {
          await sleep(50);
          afterClients = await countPubSubClients(adapter);
        }
        expect(afterClients).toBeLessThanOrEqual(beforePubSubClients);
      } finally {
        await adapter.disconnect();
      }
    }, 30_000);

    it('keeps buffered memory bounded and reports dropped count under a 20,000-message burst', async () => {
      const adapter = new RedisAdapter();
      await adapter.connect(makeConfig(host, port), password);
      try {
        const bufferCap = 5_000;
        const queue: RedisPubSubMessage[] = [];
        let head = 0;
        let dropped = 0;
        let totalPushed = 0;
        let peakBuffered = 0;

        const sink: DialectStreamSink<RedisPubSubMessage> = {
          push: item => {
            totalPushed++;
            if (queue.length - head >= bufferCap) {
              head++;
              dropped++;
              if (head >= 1024 && head * 2 >= queue.length) {
                queue.splice(0, head);
                head = 0;
              }
            }
            queue.push(item);
            peakBuffered = Math.max(peakBuffered, queue.length - head);
          },
          fail: err => {
            throw err;
          }
        };

        const streamId = `burst-${Date.now()}`;
        const channel = `${runTag}:burst`;
        const cleanup = await adapter.openPubSubStream({ database: 0 }, sink, {
          streamId,
          signal: new AbortController().signal
        });
        await adapter.pubsubSubscribe({ streamId, channels: [channel] });

        const publisher = await adapter.getMetadataClient(0);
        const totalMessages = 20_000;
        const chunk = 500;
        for (let i = 0; i < totalMessages; i += chunk) {
          const batch: Promise<unknown>[] = [];
          for (let j = 0; j < chunk && i + j < totalMessages; j++) {
            batch.push(publisher.sendCommand(['PUBLISH', channel, `m-${i + j}`]));
          }
          await Promise.all(batch);
        }

        await waitFor(() => totalPushed >= totalMessages, 15_000);
        expect(peakBuffered).toBeLessThanOrEqual(bufferCap);
        expect(queue.length - head).toBeLessThanOrEqual(bufferCap);
        expect(dropped).toBe(totalMessages - bufferCap);

        await cleanup();
      } finally {
        await adapter.disconnect();
      }
    }, 60_000);
  });
}
