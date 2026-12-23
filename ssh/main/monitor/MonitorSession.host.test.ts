/**
 * The Monitor over a real SSH connection: ssh2's own `Server` in-process, whose
 * exec requests run a real local `sh` — so the script reads this machine's
 * /proc exactly as it would a server's. Linux only (the Monitor is too).
 */
import { spawn } from 'child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, Server, utils } from 'ssh2';
import { generateTestKeyPair } from '../testing/testKeys';
import type { AddressInfo } from 'net';
import type {
  SshHostConfig,
  SshKnownHost,
  SshMonitorSample,
  SshPortMessage,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import { fingerprintOf } from '../hostKeys';
import type { SessionPort } from '../SessionBase';

vi.setConfig({ testTimeout: 20_000 });

const HOST_KEY = generateTestKeyPair();
const linux = process.platform === 'linux';

let servers: Server[] = [];
let connections: SshHostConnection[] = [];
afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const s of servers) s.close();
  connections = [];
  servers = [];
});

/** An SSH server whose exec channels run `command` locally (default: what was asked). */
async function startServer(
  command?: string
): Promise<{ port: number; execs: string[]; closed: () => number }> {
  const execs: string[] = [];
  let closed = 0;
  const server = new Server({ hostKeys: [HOST_KEY.private] }, client => {
    client.on('authentication', ctx =>
      ctx.method === 'password' && ctx.password === 'pw' ? ctx.accept() : ctx.reject(['password'])
    );
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept();
        session.on('exec', (acceptExec, _reject, info) => {
          execs.push(info.command);
          const channel = acceptExec();
          const child = spawn('/bin/sh', ['-c', command ?? info.command]);
          channel.pipe(child.stdin);
          child.stdout.pipe(channel);
          child.stderr.pipe(channel.stderr);
          child.on('exit', code => {
            closed++;
            channel.exit(code ?? 0);
            channel.end();
          });
          channel.on('close', () => child.kill());
        });
      });
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, execs, closed: () => closed };
}

class FakePort implements SessionPort {
  readonly received: SshPortMessage[] = [];
  closed = false;
  private listeners: Array<(e: { data: unknown }) => void> = [];
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {
    this.closed = true;
  }
  send(msg: SshPortMessage): void {
    for (const l of this.listeners) l({ data: msg });
  }
  of<T extends SshPortMessage['t']>(t: T): Extract<SshPortMessage, { t: T }>[] {
    return this.received.filter((m): m is Extract<SshPortMessage, { t: T }> => m.t === t);
  }
  get statuses(): SshSessionStatus[] {
    return this.of('status').map(m => m.status);
  }
  async until(check: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise(r => setTimeout(r, 20));
    }
  }
}

function connect(port: number) {
  const blob = (
    utils.parseKey(HOST_KEY.public) as ReturnType<typeof utils.parseKey> & {
      getPublicSSH(): Buffer;
    }
  ).getPublicSSH();
  const known: SshKnownHost[] = [
    {
      host: '127.0.0.1',
      port,
      keyType: 'ssh-ed25519',
      keyBase64: blob.toString('base64'),
      fingerprint: fingerprintOf(blob),
      addedAt: 'now'
    }
  ];
  const connection = new SshHostConnection({
    lookupKnownHosts: async () => known,
    saveKnownHost: () => {},
    reportStatus: () => {},
    onIdle: () => {},
    readFile: async () => Buffer.alloc(0),
    createClient: () => new Client(),
    env: { platform: process.platform }
  });
  connections.push(connection);
  const config: SshHostConfig = {
    id: 'h1',
    name: 'box',
    kind: 'ssh',
    host: '127.0.0.1',
    port,
    user: 'ada',
    auth: { method: 'password', password: 'pw' }
  };
  return { connection, config };
}

describe.runIf(linux)('MonitorSession', () => {
  it('reports the server once, then a sample every interval', async () => {
    const { port, execs } = await startServer();
    const { connection, config } = connect(port);
    const tab = new FakePort();
    connection.openMonitor('m1', config, 1, tab);

    await tab.until(() => tab.of('monitor-sample').length >= 2, 'two samples');
    // One long-lived exec, fed the script on stdin — nothing in the command line.
    expect(execs).toEqual(['sh -s']);
    expect(tab.statuses.at(-1)).toMatchObject({ state: 'ready' });
    const [info] = tab.of('monitor-info');
    expect(info.info.kernel).toMatch(/^Linux /);
    const sample: SshMonitorSample = tab.of('monitor-sample')[1].sample;
    expect(sample.memory.total).toBeGreaterThan(0);
    expect(sample.disks.length).toBeGreaterThan(0);
    expect(sample.processes.length).toBeGreaterThan(0);
  });

  it('gives a tab that attaches later the info and the samples so far', async () => {
    const { port } = await startServer();
    const { connection, config } = connect(port);
    const first = new FakePort();
    connection.openMonitor('m1', config, 1, first);
    await first.until(() => first.of('monitor-sample').length >= 2, 'samples');

    const second = new FakePort();
    connection.attach('m1', second);
    await second.until(() => second.of('monitor-history').length > 0, 'history');
    expect(second.of('monitor-info')).toHaveLength(1);
    expect(second.of('monitor-history')[0].samples.length).toBeGreaterThanOrEqual(2);
  });

  it('restarts the loop, not the session, for a new interval', async () => {
    const { port, execs } = await startServer();
    const { connection, config } = connect(port);
    const tab = new FakePort();
    connection.openMonitor('m1', config, 1, tab);
    await tab.until(() => tab.of('monitor-sample').length >= 1, 'a sample');

    tab.send({ t: 'monitor-interval', seconds: 2 });
    await tab.until(() => execs.length === 2, 'a second exec');
    // The same interval again is not a restart.
    tab.send({ t: 'monitor-interval', seconds: 2 });
    const before = tab.of('monitor-sample').length;
    await tab.until(() => tab.of('monitor-sample').length > before, 'samples resume');
    expect(execs).toHaveLength(2);
    expect(tab.statuses.some(s => s.state === 'closed' || s.state === 'error')).toBe(false);
  });

  it('says so, and stays open, when the server is not Linux', async () => {
    // A server without /proc/stat, as the script sees it.
    const { port } = await startServer("cat >/dev/null; echo '@@UNSUPPORTED'");
    const { connection, config } = connect(port);
    const tab = new FakePort();
    connection.openMonitor('m1', config, 1, tab);
    await tab.until(() => tab.of('monitor-error').length > 0, 'the error');
    expect(tab.of('monitor-error')[0]).toMatchObject({ unsupported: true });
    expect(tab.statuses.at(-1)).toMatchObject({ state: 'ready' });
  });

  it('explains a server that never ran the script', async () => {
    const { port } = await startServer('cat >/dev/null; echo "This account is SFTP only." >&2');
    const { connection, config } = connect(port);
    const tab = new FakePort();
    connection.openMonitor('m1', config, 1, tab);
    await tab.until(() => tab.statuses.some(s => s.state === 'closed'), 'closed');
    const closed = tab.statuses.find(s => s.state === 'closed');
    expect(closed?.state === 'closed' && closed.reason).toContain('This account is SFTP only.');
  });
});
