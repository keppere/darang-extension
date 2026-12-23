/**
 * The database tunnel against real SSH servers (ssh2's in-process Server) and
 * a TCP echo server standing in for the database.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, statSync } from 'fs';
import { dirname } from 'path';
import {
  connect as netConnect,
  createServer as netServer,
  type AddressInfo,
  type Server as NetServer
} from 'net';
import { Server, utils } from 'ssh2';
import { generateTestKeyPair } from './testing/testKeys';
import type { SshHostConfig, SshKnownHost } from '@ext/ssh/shared/types';
import { fingerprintOf, knownHostsKey } from './hostKeys';
import { openDbTunnel, tunnelProblem, type DbTunnel } from './dbTunnel';

vi.setConfig({ testTimeout: 20_000 });

const KEY_A = generateTestKeyPair();
const KEY_B = generateTestKeyPair();

const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

interface Log {
  auths: string[];
  clients: Set<{ end(): void }>;
}

async function sshServer(hostKey: { private: string }, password = 'pw') {
  const log: Log = { auths: [], clients: new Set() };
  const server = new Server({ hostKeys: [hostKey.private] }, client => {
    log.clients.add(client);
    client.on('authentication', ctx => {
      log.auths.push(ctx.method);
      if (ctx.method === 'password' && ctx.password === password) return ctx.accept();
      ctx.reject(['password']);
    });
    client.on('tcpip', (accept, _reject, info) => {
      const channel = accept();
      const socket = netConnect(info.destPort, info.destIP);
      channel.pipe(socket).pipe(channel);
      socket.on('error', () => channel.destroy());
      channel.on('error', () => socket.destroy());
    });
    client.on('error', () => {});
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => {
    for (const c of log.clients) c.end();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, log };
}

async function echoServer() {
  const server: NetServer = netServer(sock => sock.pipe(sock));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  return (server.address() as AddressInfo).port;
}

const trusted = (key: { public: string }, port: number): SshKnownHost => {
  const parsed = utils.parseKey(key.public);
  if (parsed instanceof Error) throw parsed;
  const blob = parsed.getPublicSSH();
  return {
    host: '127.0.0.1',
    port,
    keyType: 'ssh-ed25519',
    keyBase64: blob.toString('base64'),
    fingerprint: fingerprintOf(blob),
    addedAt: 'now'
  };
};

const hop = (name: string, port: number, auth: SshHostConfig['auth']): SshHostConfig => ({
  id: name,
  name,
  kind: 'ssh',
  host: '127.0.0.1',
  port,
  user: 'ada',
  auth
});

const roundTrip = (path: string, text: string) =>
  new Promise<string>((resolve, reject) => {
    const sock = netConnect({ path }, () => sock.write(text));
    sock.once('data', d => {
      resolve(d.toString());
      sock.destroy();
    });
    sock.once('error', reject);
    sock.once('close', () => reject(new Error('closed')));
  });

function track(tunnel: DbTunnel) {
  closers.push(() => tunnel.close());
  return tunnel;
}

describe('openDbTunnel', () => {
  it('carries the database connection through the SSH host', async () => {
    const ssh = await sshServer(KEY_A);
    const db = await echoServer();
    const tunnel = track(
      await openDbTunnel({
        chain: [hop('bastion', ssh.port, { method: 'password', password: 'pw' })],
        known: { [knownHostsKey('127.0.0.1', ssh.port)]: [trusted(KEY_A, ssh.port)] },
        target: { host: '127.0.0.1', port: db }
      })
    );
    expect(await roundTrip(tunnel.socketPath, 'select 1')).toBe('select 1');
    // Never a TCP port another process or user could reach.
    expect(tunnel.socketPath).not.toMatch(/^\d+$/);
    if (process.platform !== 'win32') {
      expect((statSync(dirname(tunnel.socketPath)).mode & 0o777).toString(8)).toBe('700');
    }
    // A pool opens several connections: each gets its own channel.
    const [a, b] = await Promise.all([
      roundTrip(tunnel.socketPath, 'a'),
      roundTrip(tunnel.socketPath, 'b')
    ]);
    expect([a, b]).toEqual(['a', 'b']);
  });

  it('goes through a chain of SSH hosts', async () => {
    const outer = await sshServer(KEY_A);
    const inner = await sshServer(KEY_B, 'inner-pw');
    const db = await echoServer();
    const tunnel = track(
      await openDbTunnel({
        chain: [
          hop('outer', outer.port, { method: 'password', password: 'pw' }),
          hop('inner', inner.port, { method: 'password', password: 'inner-pw' })
        ],
        known: {
          [knownHostsKey('127.0.0.1', outer.port)]: [trusted(KEY_A, outer.port)],
          [knownHostsKey('127.0.0.1', inner.port)]: [trusted(KEY_B, inner.port)]
        },
        target: { host: '127.0.0.1', port: db }
      })
    );
    expect(await roundTrip(tunnel.socketPath, 'hello')).toBe('hello');
  });

  it('refuses a host whose key is not trusted yet, before sending any credentials', async () => {
    const ssh = await sshServer(KEY_A);
    await expect(
      openDbTunnel({
        chain: [hop('bastion', ssh.port, { method: 'password', password: 'pw' })],
        known: {},
        target: { host: '127.0.0.1', port: 1 }
      })
    ).rejects.toMatchObject({
      code: 'SSH_TUNNEL',
      message: expect.stringMatching(/isn't trusted/)
    });
    expect(ssh.log.auths).toEqual([]);
  });

  it('refuses a changed host key', async () => {
    const ssh = await sshServer(KEY_A);
    await expect(
      openDbTunnel({
        chain: [hop('bastion', ssh.port, { method: 'password', password: 'pw' })],
        known: { [knownHostsKey('127.0.0.1', ssh.port)]: [trusted(KEY_B, ssh.port)] },
        target: { host: '127.0.0.1', port: 1 }
      })
    ).rejects.toThrow(/has changed/);
    expect(ssh.log.auths).toEqual([]);
  });

  it('refuses a host that asks for its password each time — nobody is there to type it', async () => {
    await expect(
      openDbTunnel({
        chain: [hop('bastion', 22, { method: 'password', savePassword: false })],
        known: {},
        target: { host: '127.0.0.1', port: 1 }
      })
    ).rejects.toThrow(/asks for its password each time/);
  });

  it('refuses an encrypted key whose passphrase is not saved', async () => {
    const encrypted = generateTestKeyPair({
      passphrase: 'secret',
      cipher: 'aes256-cbc',
      rounds: 4
    });
    await expect(
      openDbTunnel({
        chain: [hop('bastion', 22, { method: 'privateKey', privateKey: encrypted.private })],
        known: {},
        target: { host: '127.0.0.1', port: 1 }
      })
    ).rejects.toThrow(/passphrase saved/);
  });

  it('reports wrong saved credentials by host name', async () => {
    const ssh = await sshServer(KEY_A, 'right');
    await expect(
      openDbTunnel({
        chain: [hop('bastion', ssh.port, { method: 'password', password: 'wrong' })],
        known: { [knownHostsKey('127.0.0.1', ssh.port)]: [trusted(KEY_A, ssh.port)] },
        target: { host: '127.0.0.1', port: 1 }
      })
    ).rejects.toThrow(/bastion did not accept the saved credentials/);
  });

  it('drops local connections at once when the SSH host goes away', async () => {
    const ssh = await sshServer(KEY_A);
    const db = await echoServer();
    const tunnel = track(
      await openDbTunnel({
        chain: [hop('bastion', ssh.port, { method: 'password', password: 'pw' })],
        known: { [knownHostsKey('127.0.0.1', ssh.port)]: [trusted(KEY_A, ssh.port)] },
        target: { host: '127.0.0.1', port: db }
      })
    );
    expect(await roundTrip(tunnel.socketPath, 'x')).toBe('x');
    expect(tunnel.closed).toBe(false);
    for (const c of ssh.log.clients) c.end();
    await new Promise(r => setTimeout(r, 200));
    expect(tunnel.closed).toBe(true);
    await expect(roundTrip(tunnel.socketPath, 'y')).rejects.toThrow();
    // The private directory goes with it.
    if (process.platform !== 'win32') expect(existsSync(dirname(tunnel.socketPath))).toBe(false);
  });
});

describe('tunnelProblem', () => {
  const entry = (host: string, port: number, revoked = false): SshKnownHost => ({
    host,
    port,
    keyType: 'ssh-ed25519',
    keyBase64: 'AAAA',
    fingerprint: 'SHA256:x',
    addedAt: '',
    revoked
  });
  const deps = {
    createClient: () => {
      throw new Error('not dialled');
    },
    readKeyFile: async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    env: { platform: 'linux' as const }
  };

  it('is null when every hop is trusted and can log in on its own', async () => {
    const h = hop('bastion', 22, { method: 'password', password: 'pw' });
    expect(
      await tunnelProblem([h], { [knownHostsKey(h.host, 22)]: [entry(h.host, 22)] }, deps)
    ).toBeNull();
  });

  it('names the hop whose key is untrusted, a revoked key not counting as trusted', async () => {
    const h = hop('bastion', 22, { method: 'password', password: 'pw' });
    expect(await tunnelProblem([h], {}, deps)).toMatch(/bastion's host key isn't trusted/);
    expect(
      await tunnelProblem([h], { [knownHostsKey(h.host, 22)]: [entry(h.host, 22, true)] }, deps)
    ).toMatch(/isn't trusted/);
  });

  it('names the missing login: an unsaved password, a missing key file, no agent', async () => {
    const known = (h: SshHostConfig) => ({ [knownHostsKey(h.host, 22)]: [entry(h.host, 22)] });
    const ask = hop('a', 22, { method: 'password', savePassword: false });
    expect(await tunnelProblem([ask], known(ask), deps)).toMatch(/asks for its password/);
    const file = hop('b', 22, { method: 'privateKey', privateKeyPath: '~/.ssh/nope' });
    expect(await tunnelProblem([file], known(file), deps)).toMatch(/not on this device/);
    const agent = hop('c', 22, { method: 'agent' });
    expect(await tunnelProblem([agent], known(agent), deps)).toMatch(/No SSH agent/);
  });
});
