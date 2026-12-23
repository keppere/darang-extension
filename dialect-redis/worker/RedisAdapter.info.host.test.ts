import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { tokenizeRedisDocument } from '@ext/dialect-redis/shared';
import { RedisAdapter } from './RedisAdapter';
import type { ManagedRedisClient, RedisClientFactory } from './RedisAdapter.core';
import { isTelemetryReadCommand } from './RedisAdapter.info';

const baseConfig: ConnectionConfig = {
  id: 'redis-info-test',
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
  readonly sent: Array<string[]> = [];

  constructor(
    readonly role: string,
    private readonly handler: CommandHandler,
    private readonly spawn: (role: string) => FakeClient
  ) {}

  async connect(): Promise<void> {
    this.isOpen = true;
  }

  async close(): Promise<void> {
    this.isOpen = false;
  }

  destroy(): void {
    this.isOpen = false;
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

  duplicate(overrides?: { database?: number }): ManagedRedisClient {
    return this.spawn(`dup:db${overrides?.database ?? 0}`);
  }

  on(): this {
    return this;
  }
}

function createHarness(handler: CommandHandler) {
  const clients: FakeClient[] = [];
  const spawn = (role: string): FakeClient => {
    const client = new FakeClient(role, handler, spawn);
    clients.push(client);
    return client;
  };
  const factory: RedisClientFactory = () => spawn('primary');
  return { clients, factory };
}

describe('RedisAdapter.info', () => {
  it('recognizes single read-only telemetry commands and excludes writes and multi-command docs', () => {
    expect(isTelemetryReadCommand(tokenizeRedisDocument('INFO clients'))).toBe(true);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('CLIENT LIST'))).toBe(true);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('SLOWLOG GET 128'))).toBe(true);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('LATENCY LATEST'))).toBe(true);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('MEMORY STATS'))).toBe(true);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('CLIENT KILL ID 1'))).toBe(false);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('SLOWLOG RESET'))).toBe(false);
    expect(isTelemetryReadCommand(tokenizeRedisDocument('INFO clients\nPING'))).toBe(false);
  });

  it('routes internal telemetry reads to the metadata client and leaves console tabs on console clients', async () => {
    const { clients, factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'INFO') return '# Clients\r\nconnected_clients:2\r\nblocked_clients:0\r\n';
      if (cmd === 'CLIENT' && String(args[1]).toUpperCase() === 'LIST') {
        return 'id=1 addr=127.0.0.1:50000 name= db=0 flags=N idle=0 cmd=client|list\n';
      }
      if (cmd === 'CLIENT' && String(args[1]).toUpperCase() === 'ID') return '99';
      if (cmd === 'SLOWLOG') return [['1', '1700000000', '1200', ['GET', 'k']]];
      if (cmd === 'LATENCY') return [['command', '1700000000', '5', '12']];
      if (cmd === 'MEMORY' && String(args[1]).toUpperCase() === 'STATS') {
        return new Map<string, unknown>([
          ['total.allocated', '2048'],
          ['peak.allocated', '4096']
        ]);
      }
      return 'OK';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    const infoRes = await adapter.query('INFO clients', [], '0');
    expect(infoRes.fields.map(f => f.name)).toEqual(['value']);
    expect(infoRes.rows[0]?.value).toContain('connected_clients:2');

    const slowRes = await adapter.query('SLOWLOG GET 128', [], '0');
    expect(slowRes.fields.map(f => f.name)).toEqual(['#', 'value']);
    expect(slowRes.rows).toHaveLength(1);

    const latRes = await adapter.query('LATENCY LATEST', [], '0');
    expect(latRes.rows).toHaveLength(1);

    const memRes = await adapter.query('MEMORY STATS', [], '0');
    expect(memRes.fields.map(f => f.name)).toEqual(['field', 'value']);
    expect(memRes.rows).toEqual([
      { field: 'total.allocated', value: '2048' },
      { field: 'peak.allocated', value: '4096' }
    ]);

    // No console client should have been opened for internal telemetry reads.
    expect(clients).toHaveLength(1);

    // A console tab with sessionKey still opens and uses its own console client.
    const consoleRes = await adapter.query(
      'INFO clients',
      [],
      '0',
      undefined,
      undefined,
      'redis',
      undefined,
      { sessionKey: 'tab-1' }
    );
    expect(consoleRes.rows).toEqual(infoRes.rows);
    expect(clients).toHaveLength(2);

    // Writes stay on the console guard path (ECONFIRM on CLIENT KILL).
    await expect(adapter.query('CLIENT KILL ID 1', [], '0')).rejects.toMatchObject({
      code: 'ECONFIRM'
    });

    await adapter.disconnect();
  });

  it('maps NOPERM and ERR unknown command on telemetry reads to a clear ACL error message', async () => {
    const { factory } = createHarness(args => {
      const cmd = String(args[0]).toUpperCase();
      if (cmd === 'CLIENT')
        throw new Error("NOPERM User restricted has no permissions to run 'client|list'");
      if (cmd === 'LATENCY') throw new Error("ERR unknown command 'LATENCY'");
      if (cmd === 'MEMORY')
        throw new Error("NOPERM User restricted has no permissions to run 'memory|stats'");
      return 'OK';
    });

    const adapter = new RedisAdapter(factory);
    await adapter.connect(baseConfig, '');

    await expect(adapter.query('CLIENT LIST', [], '0')).rejects.toThrow(
      /Cannot run CLIENT LIST: the connection's ACL user is not allowed to run this command\./
    );
    await expect(adapter.query('CLIENT LIST', [], '0')).rejects.toMatchObject({
      code: 'NOPERM'
    });
    await expect(adapter.query('LATENCY LATEST', [], '0')).rejects.toThrow(
      /Cannot run LATENCY LATEST: the connection's ACL user is not allowed to run this command\./
    );
    await expect(adapter.query('MEMORY STATS', [], '0')).rejects.toThrow(
      /Cannot run MEMORY STATS: the connection's ACL user is not allowed to run this command\./
    );

    await adapter.disconnect();
  });
});
