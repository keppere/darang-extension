import { describe, it, expect } from 'vitest';
import { createClient } from 'redis';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { sleep } from '@shared/utils/async';
import { RedisAdapter } from './RedisAdapter';

// A master, a replica and a Sentinel on a Docker network, reached through the address map
// (lab notes in the PR for #486).
const HOST = process.env.REDIS_SENTINEL_TEST_HOST ?? '127.0.0.1';
const PORT = process.env.REDIS_SENTINEL_TEST_PORT
  ? Number(process.env.REDIS_SENTINEL_TEST_PORT)
  : undefined;
const MASTER = process.env.REDIS_SENTINEL_TEST_MASTER ?? 'mymaster';
const PASSWORD = process.env.REDIS_SENTINEL_TEST_PASSWORD ?? '';
const SENTINEL_PASSWORD = process.env.REDIS_SENTINEL_TEST_SENTINEL_PASSWORD ?? '';
const ADDRESS_MAP = process.env.REDIS_SENTINEL_TEST_ADDRESS_MAP ?? '';

function sentinelConfig(
  overrides: Partial<ConnectionConfig['redisOptions']> = {}
): ConnectionConfig {
  return {
    id: `redis-sentinel-int-${Date.now()}`,
    name: 'Redis Sentinel Integration',
    dialect: 'redis',
    host: HOST,
    port: PORT ?? 26379,
    user: '',
    redisOptions: {
      mode: 'sentinel',
      sentinelMasterName: MASTER,
      sentinelPassword: SENTINEL_PASSWORD || undefined,
      addressMap: ADDRESS_MAP,
      ...overrides
    }
  };
}

async function role(client: { sendCommand(args: string[]): Promise<unknown> }): Promise<string> {
  const reply = (await client.sendCommand(['ROLE'])) as unknown[];
  return String(reply[0]);
}

/** Waits until `check` is true, polling; fails after `timeoutMs`. */
async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`condition not met within ${timeoutMs} ms`);
}

describe.skipIf(!PORT)('RedisAdapter Sentinel mode (live Sentinel)', () => {
  it('connects to the master Sentinel reports, through the address map, with every D3a client', async () => {
    const adapter = new RedisAdapter();
    try {
      await adapter.connect(sentinelConfig(), PASSWORD);
      expect(await adapter.getVersion()).toMatch(
        new RegExp(`^Redis \\d+\\.\\S+ · ${MASTER} at 127\\.0\\.0\\.1:\\d+$`)
      );
      expect(await adapter.getConnectionNote()).toMatch(/^Sentinel master /);
      expect((await adapter.getDatabases()).slice(0, 2)).toEqual(['db0', 'db1']);
      expect(await role(await adapter.getMetadataClient(1))).toBe('master');
      await adapter.getConsoleClient('console-1');
      await adapter.acquireEditClient();
      await adapter.openSubscriberClient('sub-1');
      expect(adapter.getTrackedClientCount()).toBe(5);
    } finally {
      await adapter.disconnect();
    }
    expect(adapter.getTrackedClientCount()).toBe(0);
  });

  it('reports a wrong sentinel password as WRONGPASS and an unknown master by name', async () => {
    const wrong = new RedisAdapter();
    await expect(
      wrong.connect(sentinelConfig({ sentinelPassword: 'not-the-sentinel-password' }), PASSWORD)
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(WRONGPASS|NOAUTH)$/) });

    // The watcher never logs in to the data nodes: a wrong data password is reported by the master itself.
    const wrongData = new RedisAdapter();
    await expect(
      wrongData.connect(sentinelConfig(), 'not-the-data-password')
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(WRONGPASS|NOAUTH)$/) });
    expect(wrongData.getTrackedClientCount()).toBe(0);

    const unknown = new RedisAdapter();
    await expect(
      unknown.connect(sentinelConfig({ sentinelMasterName: 'no-such-master' }), PASSWORD)
    ).rejects.toMatchObject({ code: 'REDIS_SENTINEL_MASTER' });
  }, 30_000);

  it('follows SENTINEL FAILOVER during an edit: the edit fails, the next one lands on the new master', async () => {
    const adapter = new RedisAdapter();
    const sentinel = createClient({
      socket: { host: HOST, port: PORT, reconnectStrategy: false },
      ...(SENTINEL_PASSWORD ? { password: SENTINEL_PASSWORD } : {})
    });
    sentinel.on('error', () => undefined);
    const key = `darang:int:sentinel:${Date.now()}`;
    try {
      await adapter.connect(sentinelConfig(), PASSWORD);
      const before = await adapter.getVersion();

      const edit = await adapter.acquireEditClient();
      await edit.sendCommand(['WATCH', key]);

      await sentinel.connect();
      await sentinel.sendCommand(['SENTINEL', 'FAILOVER', MASTER]);
      await waitFor(async () => (await adapter.getVersion()) !== before, 30_000);

      // The edit's client pointed at the demoted master: it is gone, so the write cannot land on a replica.
      expect(edit.isOpen).toBe(false);
      await expect(edit.sendCommand(['SET', key, 'stale'])).rejects.toBeDefined();

      const next = await adapter.acquireEditClient();
      expect(await role(next)).toBe('master');
      expect(await next.sendCommand(['GET', key])).toBeNull();
      await next.sendCommand(['SET', key, 'fresh', 'EX', '60']);
      expect(await (await adapter.getMetadataClient(0)).sendCommand(['GET', key])).toBe('fresh');
      await adapter.releaseEditClient(next);
    } finally {
      await adapter.disconnect();
      if (sentinel.isOpen) await sentinel.close();
    }
  }, 60_000);
});
