/**
 * Remote (-R) and dynamic (-D) forwarding against real OpenSSH servers from e2e/ssh-lab
 * (Ubuntu 18.04 and Alpine). Start them with `e2e/ssh-lab/lab.sh up` and run with the
 * SSH_LAB / SSH_LAB_KEY it prints; skipped otherwise.
 */
import * as fs from 'fs';
import { readFile } from 'fs/promises';
import { createServer, connect as netConnect, type AddressInfo, type Server } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'ssh2';
import type { SshForwardState, SshHostConfig, SshPortMessage } from '@ext/ssh/shared/types';
import { SshHostConnection } from './SshHostConnection';
import type { SessionPort } from './SessionBase';

vi.setConfig({ testTimeout: 60_000 });

const LAB = (process.env.SSH_LAB ?? '').split(',').filter(Boolean);
const KEY = process.env.SSH_LAB_KEY ?? '';

let connections: SshHostConnection[] = [];
let servers: Server[] = [];
afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const s of servers) s.close();
  connections = [];
  servers = [];
});

class Tab implements SessionPort {
  readonly received: SshPortMessage[] = [];
  private listeners: Array<(e: { data: unknown }) => void> = [];
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    if (message.t === 'prompt' && message.prompt.kind === 'hostkey-unknown') {
      setImmediate(() =>
        this.listeners.forEach(l =>
          l({
            data: {
              t: 'prompt-answer',
              promptId: message.promptId,
              answer: { kind: 'hostkey', decision: 'accept-once' }
            }
          })
        )
      );
    }
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {}
  async until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise(r => setTimeout(r, 50));
    }
  }
  /** The latest published state of one rule. */
  forward(id: string): SshForwardState | undefined {
    const last = [...this.received].reverse().find(m => m.t === 'forwards');
    return last && last.t === 'forwards' ? last.forwards.find(f => f.id === id) : undefined;
  }
  get ready(): boolean {
    return this.received.some(m => m.t === 'status' && m.status.state === 'ready');
  }
}

function hostConfig(target: string, extra: Partial<SshHostConfig>): SshHostConfig {
  const [host, port] = target.split(':');
  return {
    id: target,
    name: target,
    kind: 'ssh',
    host,
    port: Number(port),
    user: 'ada',
    auth: { method: 'privateKey', privateKeyPath: KEY },
    ...extra
  };
}

function open(target: string, extra: Partial<SshHostConfig>): Tab {
  const connection = new SshHostConnection({
    lookupKnownHosts: async () => [],
    saveKnownHost: () => {},
    reportStatus: () => {},
    onIdle: () => {},
    readFile: path => readFile(path),
    createClient: () => new Client(),
    env: { platform: process.platform }
  });
  connections.push(connection);
  const tab = new Tab();
  connection.openSession('s', hostConfig(target, extra), 80, 24, tab);
  return tab;
}

/** Run a command on the lab host over a second, plain ssh2 connection. */
function remoteExec(target: string, command: string): Promise<string> {
  const [host, port] = target.split(':');
  return new Promise((resolve, reject) => {
    const client = new Client();
    client
      .on('ready', () => {
        client.exec(command, (err, stream) => {
          if (err) {
            client.end();
            reject(err);
            return;
          }
          let out = '';
          stream.on('data', (d: Buffer) => (out += d.toString()));
          stream.stderr.on('data', (d: Buffer) => (out += d.toString()));
          stream.on('close', () => {
            client.end();
            resolve(out);
          });
        });
      })
      .on('error', reject)
      .connect({
        host,
        port: Number(port),
        username: 'ada',
        privateKey: fs.readFileSync(KEY)
      });
  });
}

/** An echo server on this machine; resolves with its port. */
async function echoServer(): Promise<number> {
  const server = createServer(socket => socket.pipe(socket));
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

// The Ubuntu lab host forwards; the Alpine one ships `AllowTcpForwarding no`, which is the
// server-refusal case: every forward must report an error and the shell must stay up.
const forwards = (target: string) => target.endsWith(':2201');

// Alpine's ash has no /dev/tcp and Ubuntu 18's netcat is absent, so each uses what it has.
const dial = (port: number, payload: string) =>
  `if command -v bash >/dev/null 2>&1; then bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port}; printf ${payload} >&3; timeout 5 head -c ${payload.length} <&3'; else printf ${payload} | nc -w 3 127.0.0.1 ${port}; fi`;

describe.runIf(LAB.length > 0 && KEY)('-R and -D on real OpenSSH servers', () => {
  it.each(LAB)(
    '%s: a -R forward with a server-chosen port reaches a local service',
    async target => {
      const echoPort = await echoServer();
      const tab = open(target, {
        remoteForwards: [{ id: 'r1', remotePort: 0, targetHost: '127.0.0.1', targetPort: echoPort }]
      });
      if (!forwards(target)) {
        await tab.until(
          () => tab.forward('r1')?.state === 'error',
          'forward refused by the server'
        );
        await tab.until(() => tab.ready, 'shell ready');
        return;
      }
      await tab.until(() => tab.forward('r1')?.state === 'listening', 'remote forward listening');

      const state = tab.forward('r1');
      const assigned = state && 'actualRemotePort' in state ? state.actualRemotePort : undefined;
      expect(assigned).toBeGreaterThan(1023);

      const out = await remoteExec(target, dial(assigned as number, 'ping'));
      expect(out).toContain('ping');
      await tab.until(() => tab.ready, 'shell ready');
    }
  );

  it.each(LAB)(
    '%s: a -R forward on a fixed port, and the server refusing a privileged one',
    async target => {
      const echoPort = await echoServer();
      const fixed = 20000 + Math.floor(Math.random() * 20000);
      const tab = open(target, {
        remoteForwards: [
          { id: 'ok', remotePort: fixed, targetHost: '127.0.0.1', targetPort: echoPort },
          { id: 'priv', remotePort: 80, targetHost: '127.0.0.1', targetPort: echoPort }
        ]
      });
      if (!forwards(target)) {
        await tab.until(
          () => ['ok', 'priv'].every(id => tab.forward(id)?.state === 'error'),
          'forwards refused by the server'
        );
        await tab.until(() => tab.ready, 'shell ready');
        return;
      }
      await tab.until(() => tab.forward('ok')?.state === 'listening', 'fixed forward listening');
      await tab.until(() => tab.forward('priv')?.state === 'error', 'privileged forward refused');

      expect(await remoteExec(target, dial(fixed, 'hello'))).toContain('hello');
      // A refused forward must not take the shell down with it.
      await tab.until(() => tab.ready, 'shell ready');
    }
  );

  it.each(LAB)(
    '%s: a second rule on an already bound remote port errors, the first keeps working',
    async target => {
      const echoPort = await echoServer();
      const port = 20000 + Math.floor(Math.random() * 20000);
      const tab = open(target, {
        remoteForwards: [
          { id: 'a', remotePort: port, targetHost: '127.0.0.1', targetPort: echoPort },
          { id: 'b', remotePort: port, targetHost: '127.0.0.1', targetPort: echoPort }
        ]
      });
      await tab.until(
        () => ['a', 'b'].every(id => ['listening', 'error'].includes(tab.forward(id)?.state ?? '')),
        'both rules settled'
      );
      if (!forwards(target)) {
        expect(['a', 'b'].map(id => tab.forward(id)?.state)).toEqual(['error', 'error']);
        return;
      }
      const states = ['a', 'b'].map(id => tab.forward(id)?.state).sort();
      expect(states).toEqual(['error', 'listening']);
      expect(await remoteExec(target, dial(port, 'dup'))).toContain('dup');
    }
  );

  it.each(LAB)(
    '%s: a -D proxy carries a SOCKS5 CONNECT to a port on the remote side',
    async target => {
      const local = await new Promise<number>(resolve => {
        const probe = createServer();
        probe.listen(0, '127.0.0.1', () => {
          const p = (probe.address() as AddressInfo).port;
          probe.close(() => resolve(p));
        });
      });
      const tab = open(target, { dynamicForwards: [{ id: 'd1', localPort: local }] });
      await tab.until(() => tab.forward('d1')?.state === 'listening', 'dynamic forward listening');

      // CONNECT to 127.0.0.1:22 as seen from the lab host: the sshd banner comes back.
      const banner = await new Promise<string>((resolve, reject) => {
        const s = netConnect(local, '127.0.0.1');
        let stage = 0;
        let text = '';
        s.on('error', reject);
        s.on('connect', () => s.write(Buffer.from([0x05, 0x01, 0x00])));
        s.on('data', (d: Buffer) => {
          if (stage === 0) {
            stage = 1;
            s.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x00, 0x16]));
          } else if (stage === 1) {
            if (d[1] !== 0x00) {
              // REP 0x05: the server refused the forwarded connection.
              s.destroy();
              resolve(`refused:${d[1]}`);
              return;
            }
            stage = 2;
          } else {
            text += d.toString();
            if (text.includes('\n')) {
              s.destroy();
              resolve(text);
            }
          }
        });
        setTimeout(() => reject(new Error('no banner through the proxy')), 15_000);
      });
      if (forwards(target)) {
        expect(banner).toMatch(/^SSH-2\.0-OpenSSH/);
      } else {
        expect(banner).toBe('refused:5');
      }
    }
  );
});
