import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { RedisAdapter } from './RedisAdapter';
import type { ManagedRedisClient, RedisClientFactory } from './RedisAdapter.core';

const NL = String.fromCharCode(10);

const baseConfig: ConnectionConfig = {
  id: 'redis-unit-test',
  name: 'Unit Redis',
  dialect: 'redis',
  host: '127.0.0.1',
  port: 6379,
  user: '',
  database: 'db0'
};

type CommandHandler = (
  args: ReadonlyArray<string | Buffer>,
  client: FakeClient
) => Promise<unknown> | unknown;

class FakeClient implements ManagedRedisClient {
  isOpen = false;
  destroyed = false;
  closed = false;
  readonly sent: Array<string[]> = [];
  readonly listeners: Record<string, Array<(err: unknown) => void>> = {};
  private readonly onDestroyRejects: Array<(err: Error) => void> = [];

  constructor(
    readonly id: string,
    private readonly handler: CommandHandler,
    private readonly spawn: (overrides?: { database?: number }) => FakeClient
  ) {}

  async connect(): Promise<void> {
    this.isOpen = true;
  }

  async close(): Promise<void> {
    this.isOpen = false;
    this.closed = true;
  }

  destroy(): void {
    this.isOpen = false;
    this.destroyed = true;
    const err = new Error('Socket closed unexpectedly');
    for (const reject of this.onDestroyRejects.splice(0)) reject(err);
  }

  async ping(): Promise<string> {
    return 'PONG';
  }

  async info(): Promise<string> {
    return 'redis_version:8.0.0';
  }

  async sendCommand(args: ReadonlyArray<string | Buffer>): Promise<unknown> {
    const strArgs = args.map(a => (Buffer.isBuffer(a) ? a.toString('utf8') : a));
    this.sent.push(strArgs);
    return await this.handler(args, this);
  }

  async subscribe(): Promise<void> {}
  async unsubscribe(): Promise<void> {}
  async pSubscribe(): Promise<void> {}
  async pUnsubscribe(): Promise<void> {}
  async sSubscribe(): Promise<void> {}
  async sUnsubscribe(): Promise<void> {}

  waitUntilDestroyed(): Promise<never> {
    return new Promise((_resolve, reject) => {
      this.onDestroyRejects.push(reject);
    });
  }

  duplicate(overrides?: { database?: number }): ManagedRedisClient {
    return this.spawn(overrides);
  }

  on(event: 'error', listener: (err: unknown) => void): this {
    (this.listeners[event] ??= []).push(listener);
    return this;
  }
}

function createHarness(handler: CommandHandler) {
  const clients: FakeClient[] = [];
  let seq = 0;
  const spawn = (): FakeClient => {
    const client = new FakeClient(String(++seq), handler, spawn);
    clients.push(client);
    return client;
  };
  const factory: RedisClientFactory = () => spawn();
  return { clients, factory };
}

describe('RedisAdapter.query', () => {
  it('executes commands, tracks SELECT db changes, redacts secrets, and streams batches', async () => {
    const { factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT' && String(args[1]).toUpperCase() === 'ID') return '101';
      if (cmd === 'SELECT') return 'OK';
      if (cmd === 'CONFIG' && String(args[1]).toUpperCase() === 'SET') {
        throw new Error('ERR invalid value super-secret-pw');
      }
      if (cmd === 'HGETALL') return new Map([['f1', Buffer.from('v1')]]);
      return 'OK';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    const streamedRows: Array<Record<string, unknown>> = [];
    const streamedFields: string[] = [];
    const hRes = await adapter.query(
      'HGETALL myhash',
      undefined,
      'db0',
      rows => streamedRows.push(...rows),
      fields => streamedFields.push(...fields.map(f => f.name)),
      'redis',
      undefined,
      { sessionKey: 'tab-1' }
    );
    expect(hRes.fields.map(f => f.name)).toEqual(['field', 'value']);
    expect(hRes.rows).toEqual([{ field: 'f1', value: 'v1' }]);
    expect(streamedFields).toEqual(['field', 'value']);
    expect(streamedRows).toEqual([{ field: 'f1', value: 'v1' }]);

    const selRes = await adapter.query(
      'SELECT 3',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        sessionKey: 'tab-1'
      }
    );
    expect(selRes.sessionDatabase).toBe('db3');

    // Secret in thrown error message must be scrubbed.
    await expect(
      adapter.query(
        'CONFIG SET requirepass super-secret-pw',
        undefined,
        'db3',
        undefined,
        undefined,
        'redis',
        undefined,
        {
          sessionKey: 'tab-1',
          confirmed: true
        }
      )
    ).rejects.toThrow(/\[REDACTED\]/);

    await adapter.disconnect();
  });

  it('refuses FLUSHDB with ECONFIRM when unconfirmed and runs it with confirmed: true', async () => {
    const { factory, clients } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT') return '101';
      if (cmd === 'FLUSHDB') return 'OK';
      return 'OK';
    });
    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    await expect(
      adapter.query('FLUSHDB', undefined, 'db0', undefined, undefined, 'redis')
    ).rejects.toMatchObject({ code: 'ECONFIRM' });

    // Confirm-list refusal happens before sending anything to Redis.
    expect(clients.flatMap(c => c.sent).some(args => args[0] === 'FLUSHDB')).toBe(false);

    const res = await adapter.query(
      'FLUSHDB',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        confirmed: true
      }
    );
    expect(res.rows).toEqual([{ value: 'OK' }]);

    await adapter.disconnect();
  });

  it('honors connection-level redisOptions.readOnly and redisOptions.confirmDangerous', async () => {
    const { factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT') return '101';
      if (cmd === 'FLUSHDB') return 'OK';
      if (cmd === 'PING') return 'PONG';
      return 'OK';
    });

    const roAdapter = new RedisAdapter(factory);
    await roAdapter.connect({ ...baseConfig, redisOptions: { readOnly: true } }, '');
    await expect(
      roAdapter.query('SET k v', undefined, 'db0', undefined, undefined, 'redis')
    ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });
    await roAdapter.disconnect();

    const noConfirmAdapter = new RedisAdapter(factory);
    await noConfirmAdapter.connect(
      { ...baseConfig, redisOptions: { confirmDangerous: false } },
      ''
    );
    const res = await noConfirmAdapter.query(
      'FLUSHDB',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis'
    );
    expect(res.rows).toEqual([{ value: 'OK' }]);
    await noConfirmAdapter.disconnect();
  });

  it('refuses disallowed console commands and enforces worker-side read-only guard', async () => {
    const { factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'COMMAND' && String(args[1]).toUpperCase() === 'INFO') {
        return [['set', -3, ['write'], 1, 1, 1, ['@write'], [], [], []]];
      }
      if (cmd === 'CLIENT') return '101';
      return 'PONG';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    for (const blocked of ['HELLO 3', 'CLIENT REPLY OFF', 'RESET', 'QUIT', 'MONITOR', 'AUTH pw']) {
      await expect(adapter.query(blocked)).rejects.toMatchObject({ code: 'REDIS_CONSOLE_REFUSED' });
    }
    await expect(adapter.query('SUBSCRIBE ch')).rejects.toThrow(/Pub\/Sub tab/i);

    // Read-only allows PING, refuses SET, EVAL, unknown commands
    const ping = await adapter.query(
      'PING',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        readOnly: true
      }
    );
    expect(ping.rows).toEqual([{ value: 'PONG' }]);

    await expect(
      adapter.query('SET k v', undefined, 'db0', undefined, undefined, 'redis', undefined, {
        readOnly: true
      })
    ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

    await expect(
      adapter.query(
        'EVAL "return 1" 0',
        undefined,
        'db0',
        undefined,
        undefined,
        'redis',
        undefined,
        {
          readOnly: true
        }
      )
    ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

    await expect(
      adapter.query('UNKNOWN.CMD k', undefined, 'db0', undefined, undefined, 'redis', undefined, {
        readOnly: true
      })
    ).rejects.toMatchObject({ code: 'REDIS_READ_ONLY' });

    await adapter.disconnect();
  });

  it('pre-flights unbounded reads and refuses when cardinality exceeds threshold', async () => {
    const { factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT') return '101';
      if (cmd === 'DBSIZE') return '25000';
      if (cmd === 'HLEN') return '15000';
      if (cmd === 'SCARD') return '12000';
      if (cmd === 'LLEN') return '11000';
      if (cmd === 'ZCARD') return '20000';
      return ['ok'];
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    await expect(
      adapter.query('KEYS *', undefined, 'db0', undefined, undefined, 'redis', undefined, {
        confirmed: true
      })
    ).rejects.toMatchObject({ code: 'REDIS_UNBOUNDED_READ' });
    await expect(adapter.query('HGETALL bighash')).rejects.toMatchObject({
      code: 'REDIS_UNBOUNDED_READ'
    });
    await expect(adapter.query('SMEMBERS bigset')).rejects.toMatchObject({
      code: 'REDIS_UNBOUNDED_READ'
    });
    await expect(adapter.query('LRANGE biglist 0 -1')).rejects.toMatchObject({
      code: 'REDIS_UNBOUNDED_READ'
    });
    await expect(adapter.query('ZRANGE bigzset 0 -1')).rejects.toMatchObject({
      code: 'REDIS_UNBOUNDED_READ'
    });

    // Bounded range LRANGE 0 99 passes pre-flight without refusing.
    const small = await adapter.query('LRANGE biglist 0 99');
    expect(small.rows).toEqual([{ '#': '1', value: 'ok' }]);

    await adapter.disconnect();

    // Non-refusal / non-WRONGTYPE pre-flight error (e.g. connection lost) must be rethrown.
    const { factory: failingFactory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT') return '101';
      if (cmd === 'DBSIZE') throw new Error('ECONNRESET connection reset by peer');
      return 'OK';
    });
    const failing = new RedisAdapter(failingFactory);
    await failing.connect(baseConfig, '');
    await expect(
      failing.query('KEYS *', undefined, 'db0', undefined, undefined, 'redis', undefined, {
        confirmed: true
      })
    ).rejects.toThrow(/ECONNRESET/);
    await failing.disconnect();
  });

  it('runs MULTI ... EXEC as one block and discards on mid-block error', async () => {
    let failOnBad = false;
    const { clients, factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT') return '101';
      if (cmd === 'MULTI') return 'OK';
      if (cmd === 'DISCARD') return 'OK';
      if (cmd === 'EXEC') return ['OK', '2'];
      if (cmd === 'BAD' && failOnBad) throw new Error('ERR syntax error');
      return 'QUEUED';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    const res = await adapter.query(
      ['MULTI', 'SET c 1', 'INCR c', 'EXEC'].join(NL),
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      { sessionKey: 'tx-tab' }
    );
    expect(res.rows).toEqual([
      { '#': '1', value: 'OK' },
      { '#': '2', value: '2' }
    ]);

    failOnBad = true;
    await expect(
      adapter.query(
        ['MULTI', 'BAD', 'EXEC'].join(NL),
        undefined,
        'db0',
        undefined,
        undefined,
        'redis',
        undefined,
        { sessionKey: 'tx-tab' }
      )
    ).rejects.toThrow(/syntax error/);
    // Console client sent DISCARD after mid-block failure.
    const consoleClient = clients[1];
    expect(consoleClient.sent.some(s => s[0] === 'DISCARD')).toBe(true);

    await adapter.disconnect();
  });

  it('cancels blocked commands via CLIENT UNBLOCK, busy scripts via SCRIPT KILL, and falls back to console reconnect', async () => {
    let unblockReject: ((err: Error) => void) | null = null;
    let scriptReject: ((err: Error) => void) | null = null;
    let unblockMode: 'ok' | 'noperm' = 'ok';

    const { clients, factory } = createHarness((args, client) => {
      const cmd = String(args[0]).toUpperCase();
      const sub = String(args[1] ?? '').toUpperCase();
      if (cmd === 'CLIENT' && sub === 'ID') return `cid-${client.id}`;
      if (cmd === 'BLPOP') {
        return new Promise((_resolve, reject) => {
          unblockReject = reject;
          client.waitUntilDestroyed().catch(reject);
        });
      }
      if (cmd === 'CLIENT' && sub === 'UNBLOCK') {
        if (unblockMode === 'noperm') {
          throw new Error('NOPERM this user has no permissions to run client unblock');
        }
        unblockReject?.(new Error('UNBLOCKED client unblocked via CLIENT UNBLOCK'));
        return '1';
      }
      if (cmd === 'EVAL') {
        return new Promise((_resolve, reject) => {
          scriptReject = reject;
          client.waitUntilDestroyed().catch(reject);
        });
      }
      if (cmd === 'SCRIPT' && sub === 'KILL') {
        scriptReject?.(new Error('ERR Script killed by user with SCRIPT KILL'));
        return 'OK';
      }
      return 'OK';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    // 1. Blocked command -> CLIENT UNBLOCK from metadata client, console client stays alive.
    const blpop = adapter.query(
      'BLPOP empty 30',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        sessionKey: 'tab-a',
        queryId: 'q-block'
      }
    );
    await new Promise(r => setTimeout(r, 10));
    expect(await adapter.cancelQuery('q-block')).toBe(true);
    await expect(blpop).rejects.toMatchObject({ code: 'ECANCEL' });
    const meta = clients[0];
    const consoleA = clients[1];
    expect(meta.sent.some(s => s[0] === 'CLIENT' && s[1] === 'UNBLOCK' && s[2] === 'cid-2')).toBe(
      true
    );
    expect(consoleA.destroyed).toBe(false);
    expect(meta.destroyed).toBe(false);

    // 2. Busy Lua script -> SCRIPT KILL from metadata client.
    const lua = adapter.query(
      'EVAL "while true do end" 0',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        sessionKey: 'tab-a',
        queryId: 'q-lua',
        confirmed: true
      }
    );
    await new Promise(r => setTimeout(r, 10));
    expect(await adapter.cancelQuery('q-lua')).toBe(true);
    await expect(lua).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(meta.sent.some(s => s[0] === 'SCRIPT' && s[1] === 'KILL')).toBe(true);

    // 3. NOPERM on CLIENT UNBLOCK -> destroys and reopens ONLY that console client (metadata stays open).
    unblockMode = 'noperm';
    const blpop2 = adapter.query(
      'BLPOP empty 30',
      undefined,
      'db0',
      undefined,
      undefined,
      'redis',
      undefined,
      {
        sessionKey: 'tab-a',
        queryId: 'q-fallback'
      }
    );
    await new Promise(r => setTimeout(r, 10));
    expect(await adapter.cancelQuery('q-fallback')).toBe(true);
    await expect(blpop2).rejects.toMatchObject({ code: 'ECANCEL' });
    expect(consoleA.destroyed).toBe(true);
    expect(meta.destroyed).toBe(false);
    // Reopened a fresh console client for tab-a.
    expect(clients.length).toBeGreaterThanOrEqual(3);
    expect(clients[clients.length - 1].isOpen).toBe(true);

    // Unknown queryId returns false.
    expect(await adapter.cancelQuery('nonexistent')).toBe(false);

    await adapter.disconnect();
  });

  it('caches COMMAND DOCS once per connection and returns [] on NOPERM', async () => {
    let calls = 0;
    const { factory } = createHarness(args => {
      if (String(args[0]).toUpperCase() === 'COMMAND' && String(args[1]).toUpperCase() === 'DOCS') {
        calls++;
        return ['ping', ['summary', 'Ping server', 'group', 'connection']];
      }
      return 'OK';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');
    const ac = new AbortController();
    const first = await adapter.commandDocs(ac.signal);
    const second = await adapter.commandDocs(ac.signal);
    expect(first).toEqual([
      { name: 'PING', syntax: 'PING', summary: 'Ping server', group: 'connection' }
    ]);
    expect(second).toBe(first);
    expect(calls).toBe(1);
    await adapter.disconnect();

    // NOPERM returns [] cleanly.
    const { factory: restrictedFactory } = createHarness(args => {
      if (String(args[0]).toUpperCase() === 'COMMAND') {
        throw new Error('NOPERM no access to command docs');
      }
      return 'OK';
    });
    const restricted = new RedisAdapter(restrictedFactory);
    await restricted.connect(baseConfig, '');
    expect(await restricted.commandDocs(ac.signal)).toEqual([]);
    await restricted.disconnect();
  });
});
