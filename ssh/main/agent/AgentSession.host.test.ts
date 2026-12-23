/**
 * The assistant's headless session over a real SSH connection: ssh2's own `Server` in-process, with
 * an exec handler and an SFTP subsystem backed by a temp folder. Covers the non-interactive login
 * rules (nothing is ever asked), the typed `needs-user` failures, and the caps of each request.
 */
import * as fs from 'fs';
import { execFileSync } from 'child_process';
import { createServer as netServer, connect as netConnect, type AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, Server, utils } from 'ssh2';
import type {
  SshAgentOpenOutcome,
  SshAgentOutcome,
  SshAgentRequest,
  SshAgentResults,
  SshHostConfig,
  SshKnownHost,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SshHostConnection } from '../SshHostConnection';
import { fingerprintOf } from '../hostKeys';
import type { SessionPort } from '../SessionBase';
import { generateTestKeyPair } from '../testing/testKeys';
import { serveSftp } from '../sftp/testing/localSftpServer';

vi.setConfig({ testTimeout: 20_000 });

const HOST_KEY = generateTestKeyPair();
const OTHER_HOST_KEY = generateTestKeyPair();
const ENCRYPTED_USER_KEY = generateTestKeyPair({
  passphrase: 'open sesame',
  cipher: 'aes256-cbc',
  rounds: 4
});
const unix = process.platform !== 'win32';

const blobOf = (key: { public: string }) => {
  const parsed = utils.parseKey(key.public);
  if (parsed instanceof Error) throw parsed;
  return parsed.getPublicSSH();
};

interface ServerLog {
  connections: number;
  execs: string[];
  ptys: number;
  signals: string[];
}

interface ServerOptions {
  hostKey?: { private: string };
  password?: string;
  userKey?: { public: string };
  /** Ask a one-time code through keyboard-interactive. */
  otp?: string;
}

let servers: Server[] = [];
let connections: SshHostConnection[] = [];
let remoteRoot: string;

beforeEach(() => {
  remoteRoot = fs.mkdtempSync(join(tmpdir(), 'darang-agent-remote-'));
});
afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const s of servers) s.close();
  connections = [];
  servers = [];
  fs.rmSync(remoteRoot, { recursive: true, force: true });
});

async function startServer(opts: ServerOptions = {}): Promise<{ port: number; log: ServerLog }> {
  const log: ServerLog = { connections: 0, execs: [], ptys: 0, signals: [] };
  const allowedKey = opts.userKey ? utils.parseKey(opts.userKey.public) : null;
  const server = new Server({ hostKeys: [(opts.hostKey ?? HOST_KEY).private] }, client => {
    log.connections++;
    client.on('authentication', ctx => {
      if (opts.otp && ctx.method === 'keyboard-interactive') {
        return ctx.prompt([{ prompt: 'Verification code: ', echo: true }], '', '', answers =>
          answers[0] === opts.otp ? ctx.accept() : ctx.reject(['keyboard-interactive'])
        );
      }
      if (ctx.method === 'password' && opts.password !== undefined) {
        return ctx.password === opts.password ? ctx.accept() : ctx.reject(['password']);
      }
      if (ctx.method === 'publickey' && allowedKey && !(allowedKey instanceof Error)) {
        if (!ctx.key.data.equals(allowedKey.getPublicSSH())) return ctx.reject();
        if (!ctx.signature) return ctx.accept();
        return allowedKey.verify(ctx.blob!, ctx.signature, ctx.hashAlgo)
          ? ctx.accept()
          : ctx.reject();
      }
      ctx.reject([
        ...(opts.otp ? (['keyboard-interactive'] as const) : []),
        ...(opts.password !== undefined ? (['password'] as const) : []),
        ...(opts.userKey ? (['publickey'] as const) : [])
      ]);
    });
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept();
        session.on('pty', acceptPty => {
          log.ptys++;
          acceptPty?.();
        });
        session.on('signal', (acceptSignal, _reject, info) => {
          log.signals.push(info.name);
          acceptSignal?.();
        });
        session.on('shell', acceptShell => {
          acceptShell().write('welcome\r\n');
        });
        session.on('sftp', acceptSftp => serveSftp(acceptSftp(), remoteRoot));
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec();
          log.execs.push(info.command);
          switch (info.command) {
            case 'hello':
              stream.write('hello\n');
              stream.stderr.write('warn\n');
              stream.exit(0);
              stream.end();
              break;
            case 'fail':
              stream.stderr.write('boom');
              stream.exit(3);
              stream.end();
              break;
            case 'spam':
              stream.write(Buffer.alloc(300_000, 'x'));
              stream.stderr.write(Buffer.alloc(300_000, 'y'));
              stream.exit(0);
              stream.end();
              break;
            case 'secret':
              stream.write('DB_PASSWORD=hunter2\n');
              stream.exit(0);
              stream.end();
              break;
            default:
              // 'hang' and anything else: no output until the client closes the channel.
              break;
          }
        });
      });
    });
    client.on('error', () => {});
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, log };
}

class FakePort implements SessionPort {
  readonly received: SshPortMessage[] = [];
  private listeners: Array<(e: { data: unknown }) => void> = [];
  constructor(private readonly answer?: (p: SshPrompt) => SshPromptAnswer | null) {}
  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    if (message.t === 'prompt' && this.answer) {
      const reply = this.answer(message.prompt);
      if (reply) {
        setImmediate(() =>
          this.listeners.forEach(l =>
            l({ data: { t: 'prompt-answer', promptId: message.promptId, answer: reply } })
          )
        );
      }
    }
  }
  on(event: 'message' | 'close', listener: (e: { data: unknown }) => void): unknown {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  start(): void {}
  close(): void {}
  get ready(): boolean {
    return this.received.some(m => m.t === 'status' && m.status.state === 'ready');
  }
}

async function until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(r => setTimeout(r, 20));
  }
}

function trusted(port: number, key = HOST_KEY): SshKnownHost[] {
  const blob = blobOf(key);
  return [
    {
      host: '127.0.0.1',
      port,
      keyType: 'ssh-ed25519',
      keyBase64: blob.toString('base64'),
      fingerprint: fingerprintOf(blob),
      addedAt: 'now'
    }
  ];
}

function hostConfig(port: number, auth: SshHostConfig['auth'], extra: Partial<SshHostConfig> = {}) {
  return {
    id: 'h1',
    name: 'test box',
    kind: 'ssh',
    host: '127.0.0.1',
    port,
    user: 'ada',
    auth,
    ...extra
  } as SshHostConfig;
}

function makeConnection(known: SshKnownHost[]) {
  const statuses: SshSessionStatus[] = [];
  const connection = new SshHostConnection({
    lookupKnownHosts: async () => known,
    saveKnownHost: () => {},
    reportStatus: (_id, status) => statuses.push(status),
    onIdle: () => {},
    readFile: async () => Buffer.alloc(0),
    createClient: () => new Client(),
    env: { platform: process.platform }
  });
  connections.push(connection);
  return { connection, statuses };
}

/** Open an agent session and wait for the open to settle. */
async function openAgent(
  connection: SshHostConnection,
  config: SshHostConfig,
  idleMs?: number
): Promise<SshAgentOpenOutcome> {
  let outcome: SshAgentOpenOutcome | undefined;
  connection.openAgent('a1', config, o => (outcome = o), idleMs);
  await until(() => outcome !== undefined, 'the agent session to open');
  return outcome!;
}

let requestCount = 0;
async function ask<Op extends SshAgentRequest['op']>(
  connection: SshHostConnection,
  request: Extract<SshAgentRequest, { op: Op }>
): Promise<SshAgentOutcome & { result?: SshAgentResults[Op] }> {
  return connection.agentRequest('a1', `r${requestCount++}`, request) as Promise<
    SshAgentOutcome & { result?: SshAgentResults[Op] }
  >;
}

async function readyAgent(opts: ServerOptions = {}, extra: Partial<SshHostConfig> = {}) {
  const { port, log } = await startServer({ password: 'pw', ...opts });
  const { connection, statuses } = makeConnection(trusted(port));
  const config = hostConfig(port, { method: 'password', password: 'pw' }, extra);
  expect(await openAgent(connection, config)).toEqual({ ok: true });
  return { port, log, connection, statuses, config };
}

describe('opening without anyone to ask', () => {
  it('logs in with the saved password and a trusted host key', async () => {
    const { connection } = await readyAgent();
    const outcome = await ask(connection, {
      op: 'exec',
      command: 'hello',
      timeoutMs: 5_000,
      maxBytes: 1_000
    });
    expect(outcome).toMatchObject({
      ok: true,
      result: { stdout: 'hello\n', stderr: 'warn\n', exitCode: 0 }
    });
  });

  it('fails with needs-user for a host key that is not trusted yet, instead of asking', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection } = makeConnection([]);
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'password', password: 'pw' })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
    expect(!outcome.ok && outcome.error).toMatch(/not trusted.*Connect this host once in Darang/s);
  });

  it('fails with needs-user for a changed host key', async () => {
    const { port } = await startServer({ hostKey: OTHER_HOST_KEY, password: 'pw' });
    const { connection } = makeConnection(trusted(port, HOST_KEY));
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'password', password: 'pw' })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
    expect(!outcome.ok && outcome.error).toMatch(/changed/);
  });

  it('fails with needs-user when the password is not saved', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(connection, hostConfig(port, { method: 'password' }));
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
    expect(!outcome.ok && outcome.error).toMatch(/password/);
  });

  it('fails with needs-user when the saved password is refused (it would have to ask again)', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'password', password: 'wrong' })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
  });

  it('fails with needs-user for an encrypted key whose passphrase is not saved', async () => {
    const { port } = await startServer({ userKey: ENCRYPTED_USER_KEY });
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'privateKey', privateKey: ENCRYPTED_USER_KEY.private })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
    expect(!outcome.ok && outcome.error).toMatch(/passphrase/);
  });

  it('opens with an encrypted key when its passphrase is saved', async () => {
    const { port } = await startServer({ userKey: ENCRYPTED_USER_KEY });
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(
      connection,
      hostConfig(port, {
        method: 'privateKey',
        privateKey: ENCRYPTED_USER_KEY.private,
        passphrase: 'open sesame'
      })
    );
    expect(outcome).toEqual({ ok: true });
  });

  it('fails with needs-user when the server wants a one-time code', async () => {
    const { port } = await startServer({ otp: '123456' });
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'keyboardInteractive', password: 'pw' })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'needs-user' });
    expect(!outcome.ok && outcome.error).toMatch(/code/);
  });

  it('fails with unreachable when nothing listens', async () => {
    const probe = netServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const { connection } = makeConnection(trusted(port));
    const outcome = await openAgent(
      connection,
      hostConfig(port, { method: 'password', password: 'pw' })
    );
    expect(outcome).toMatchObject({ ok: false, kind: 'unreachable' });
  });

  it('shares the login of a terminal that is already open, and a person there answers the prompts', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const { connection } = makeConnection([]);
    const config = hostConfig(port, { method: 'password', password: 'pw' });
    const tab = new FakePort(p =>
      p.kind === 'hostkey-unknown' ? { kind: 'hostkey', decision: 'accept-once' } : null
    );
    connection.openSession('t1', config, 80, 24, tab);
    // The agent joins while the terminal is still connecting: the prompt goes to the tab.
    expect(await openAgent(connection, config)).toEqual({ ok: true });
    await until(() => tab.ready, 'the terminal');
    expect(log.connections).toBe(1);
    expect(tab.received.some(m => m.t === 'prompt')).toBe(true);
  });

  it('does not open the local port forwards of a host for a headless dial', async () => {
    const probe = netServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const localPort = (probe.address() as AddressInfo).port;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const reachable = () =>
      new Promise<boolean>(resolve => {
        const socket = netConnect(localPort, '127.0.0.1');
        socket.once('connect', () => {
          socket.destroy();
          resolve(true);
        });
        socket.once('error', () => resolve(false));
      });

    const { connection, config } = await readyAgent(
      {},
      { forwards: [{ id: 'f1', localPort, remoteHost: 'db', remotePort: 5432 }] }
    );
    expect(await reachable()).toBe(false);

    // The first person to open the host gets its ports, on the connection that is already up.
    const tab = new FakePort();
    connection.openSession('t1', config, 80, 24, tab);
    await until(() => tab.ready, 'the terminal');
    await until(() => connection.sessionCount === 2, 'both sessions');
    let listening = false;
    for (let i = 0; i < 50 && !listening; i++) {
      listening = await reachable();
      if (!listening) await new Promise(r => setTimeout(r, 40));
    }
    expect(listening).toBe(true);
  });
});

describe('exec', () => {
  it('runs without a pty', async () => {
    const { connection, log } = await readyAgent();
    await ask(connection, { op: 'exec', command: 'hello', timeoutMs: 5_000, maxBytes: 100 });
    expect(log.ptys).toBe(0);
  });

  it('reports a non-zero exit', async () => {
    const { connection } = await readyAgent();
    const outcome = await ask(connection, {
      op: 'exec',
      command: 'fail',
      timeoutMs: 5_000,
      maxBytes: 100
    });
    expect(outcome).toMatchObject({ ok: true, result: { exitCode: 3, stderr: 'boom' } });
  });

  it('caps each stream and counts what it dropped', async () => {
    const { connection } = await readyAgent();
    const outcome = await ask(connection, {
      op: 'exec',
      command: 'spam',
      timeoutMs: 5_000,
      maxBytes: 1_024
    });
    expect(outcome.ok && outcome.result).toMatchObject({
      truncated: { stdout: true, stderr: true },
      bytes: { stdout: 300_000, stderr: 300_000 }
    });
    expect(outcome.ok && (outcome.result as { stdout: string }).stdout).toHaveLength(1_024);
  });

  it('times out a command that never ends and kills it', async () => {
    const { connection, log } = await readyAgent();
    const outcome = await ask(connection, {
      op: 'exec',
      command: 'hang',
      timeoutMs: 300,
      maxBytes: 100
    });
    expect(outcome).toMatchObject({ ok: true, result: { timedOut: true, exitCode: null } });
    await until(() => log.signals.includes('KILL'), 'the KILL signal');
  });

  it('stops a running command when aborted by request id', async () => {
    const { connection, log } = await readyAgent();
    const pending = connection.agentRequest('a1', 'to-abort', {
      op: 'exec',
      command: 'hang',
      timeoutMs: 30_000,
      maxBytes: 100
    });
    await until(() => log.execs.includes('hang'), 'the command to start');
    connection.abortAgent('to-abort');
    expect(await pending).toMatchObject({ ok: true, result: { aborted: true, timedOut: false } });
  });

  it('answers closed for a session that does not exist', async () => {
    const { connection } = await readyAgent();
    expect(
      await connection.agentRequest('nope', 'r', {
        op: 'exec',
        command: 'hello',
        timeoutMs: 1_000,
        maxBytes: 10
      })
    ).toMatchObject({ ok: false, code: 'closed' });
  });
});

describe('files', () => {
  it('lists a folder sorted by name, capped, with the rest counted', async () => {
    const { connection } = await readyAgent();
    for (const name of ['c.txt', 'a.txt', 'e.txt', 'b.txt', 'd.txt']) {
      fs.writeFileSync(join(remoteRoot, name), name);
    }
    const outcome = await ask(connection, { op: 'list', path: '/', maxEntries: 3 });
    expect(outcome.ok).toBe(true);
    const result = outcome.ok ? (outcome.result as SshAgentResults['list']) : null;
    expect(result?.entries.map(e => e.name)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(result).toMatchObject({ total: 5, overLimit: false });
  });

  it('says a path is not a folder, and that a folder is missing', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'f.txt'), 'x');
    expect(await ask(connection, { op: 'list', path: '/f.txt', maxEntries: 10 })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not a folder/)
    });
    expect(await ask(connection, { op: 'list', path: '/nope', maxEntries: 10 })).toMatchObject({
      ok: false,
      code: 'not-found'
    });
  });

  it('stats a file, a folder and a missing path without failing on the last', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'f.txt'), 'hello');
    fs.mkdirSync(join(remoteRoot, 'd'));
    expect(await ask(connection, { op: 'stat', path: '/f.txt' })).toMatchObject({
      ok: true,
      result: { exists: true, kind: 'file', size: 5 }
    });
    expect(await ask(connection, { op: 'stat', path: '/d' })).toMatchObject({
      ok: true,
      result: { exists: true, kind: 'dir' }
    });
    expect(await ask(connection, { op: 'stat', path: '/missing' })).toEqual({
      ok: true,
      result: { exists: false, path: '/missing' }
    });
  });

  it('reads a text file whole when it fits', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'a.txt'), 'héllo\nworld\n');
    expect(await ask(connection, { op: 'read', path: '/a.txt', maxBytes: 1_000 })).toMatchObject({
      ok: true,
      result: { content: 'héllo\nworld\n', truncated: false }
    });
  });

  it('reads only the first maxBytes of a big file and says so', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'big.log'), 'x'.repeat(100_000));
    const outcome = await ask(connection, { op: 'read', path: '/big.log', maxBytes: 4_096 });
    expect(outcome).toMatchObject({ ok: true, result: { bytesRead: 4_096, truncated: true } });
    expect(outcome.ok && (outcome.result as { content: string }).content).toHaveLength(4_096);
  });

  it('does not call a file of exactly maxBytes truncated', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'exact.txt'), 'y'.repeat(512));
    expect(await ask(connection, { op: 'read', path: '/exact.txt', maxBytes: 512 })).toMatchObject({
      ok: true,
      result: { bytesRead: 512, truncated: false }
    });
  });

  it('refuses binary content', async () => {
    const { connection } = await readyAgent();
    fs.writeFileSync(join(remoteRoot, 'blob.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]));
    expect(await ask(connection, { op: 'read', path: '/blob.bin', maxBytes: 1_000 })).toMatchObject(
      { ok: false, code: 'binary', error: expect.stringMatching(/binary/) }
    );
  });

  it('refuses a folder', async () => {
    const { connection } = await readyAgent();
    fs.mkdirSync(join(remoteRoot, 'd'));
    expect(await ask(connection, { op: 'read', path: '/d', maxBytes: 1_000 })).toMatchObject({
      ok: false,
      code: 'is-directory'
    });
  });

  it.runIf(unix)('never opens a pipe, and follows a link to one no further', async () => {
    const { connection } = await readyAgent();
    execFileSync('mkfifo', [join(remoteRoot, 'pipe')]);
    fs.symlinkSync('pipe', join(remoteRoot, 'to-pipe'));
    for (const path of ['/pipe', '/to-pipe']) {
      expect(await ask(connection, { op: 'read', path, maxBytes: 1_000 })).toMatchObject({
        ok: false,
        code: 'special-file'
      });
    }
  });

  it('says a file is missing', async () => {
    const { connection } = await readyAgent();
    expect(await ask(connection, { op: 'read', path: '/nope.txt', maxBytes: 100 })).toMatchObject({
      ok: false,
      code: 'not-found'
    });
  });
});

describe('lifetime', () => {
  it('closes itself after sitting idle, and then answers closed', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, statuses } = makeConnection(trusted(port));
    const config = hostConfig(port, { method: 'password', password: 'pw' });
    expect(await openAgent(connection, config, 150)).toEqual({ ok: true });
    await until(() => statuses.some(s => s.state === 'closed'), 'the idle close');
    expect(
      await ask(connection, { op: 'exec', command: 'hello', timeoutMs: 1_000, maxBytes: 10 })
    ).toMatchObject({ ok: false, code: 'closed' });
  });

  it('keeps a session with a request in flight from idling out', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, statuses } = makeConnection(trusted(port));
    const config = hostConfig(port, { method: 'password', password: 'pw' });
    expect(await openAgent(connection, config, 100)).toEqual({ ok: true });
    const outcome = await ask(connection, {
      op: 'exec',
      command: 'hang',
      timeoutMs: 500,
      maxBytes: 10
    });
    expect(outcome).toMatchObject({ ok: true, result: { timedOut: true } });
    expect(statuses.some(s => s.state === 'closed')).toBe(false);
  });

  it('closeSession ends it', async () => {
    const { connection } = await readyAgent();
    connection.closeSession('a1');
    expect(
      await ask(connection, { op: 'exec', command: 'hello', timeoutMs: 1_000, maxBytes: 10 })
    ).toMatchObject({ ok: false, code: 'closed' });
  });
});
