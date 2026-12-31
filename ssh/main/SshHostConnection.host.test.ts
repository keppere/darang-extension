/**
 * SshHostConnection against a real SSH server: ssh2's own `Server`, in-process
 * on a loopback port. Everything below the session layer is the real protocol
 * — key exchange, host-key verification, each auth method, pty and
 * window-change requests — so these run in CI without Docker or an sshd.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFile } from 'fs/promises';
import { connect as netConnect, createServer as netServer, Socket, type AddressInfo } from 'net';
import { Client, Server, utils } from 'ssh2';
import { generateTestKeyPair } from './testing/testKeys';
import type { AuthContext, Connection, ServerChannel } from 'ssh2';
import type {
  SshHostConfig,
  SshKnownHost,
  SshPortMessage,
  SshPrompt,
  SshPromptAnswer,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SshHostConnection, type HostConnectionDeps } from './SshHostConnection';
import { sleep } from '@shared/utils/async';
import { fingerprintOf } from './hostKeys';
import type { SessionPort } from './SessionBase';

vi.setConfig({ testTimeout: 20_000 });

const HOST_KEY = generateTestKeyPair();
const OTHER_HOST_KEY = generateTestKeyPair();
const USER_KEY = generateTestKeyPair();
const ENCRYPTED_USER_KEY = generateTestKeyPair({
  passphrase: 'open sesame',
  cipher: 'aes256-cbc',
  rounds: 4
});

const hostKeyBlob = (key: { public: string }) => {
  const parsed = utils.parseKey(key.public);
  if (parsed instanceof Error) throw parsed;
  return parsed.getPublicSSH();
};

// ── A tiny SSH server ─────────────────────────────────────────

interface ServerOptions {
  hostKey?: { private: string };
  password?: string;
  userKey?: { public: string };
  /** Require a keyboard-interactive one-time code after the key (2FA). */
  otpAfterKey?: string;
  /** Also take the password through keyboard-interactive (a hidden "Password:" prompt). */
  keyboardPassword?: boolean;
  /** Offer keyboard-interactive only — no plain password method. */
  keyboardOnly?: boolean;
  /** Act as a jump host: accept direct-tcpip requests and connect them onwards. */
  allowTcpip?: boolean;
  /** Allow tcpip-forward requests (-R). */
  allowForwardIn?: boolean;
  /** Fixed port to allocate when remotePort is 0. */
  assignedRemotePort?: number;
  /** Delay answering tcpip-forward request. */
  delayForwardInMs?: number;
}

interface ServerLog {
  connections: number;
  authAttempts: string[];
  ptys: Array<{ cols: number; rows: number; term: string }>;
  windowChanges: Array<{ cols: number; rows: number }>;
  shells: ServerChannel[];
  /** Where direct-tcpip (ProxyJump / -L) requests asked to go. */
  forwards: Array<{ host: string; port: number }>;
  /** Global tcpip-forward requests received. */
  remoteForwards: Array<{ bindAddr: string; bindPort: number }>;
  /** Global cancel-tcpip-forward requests received. */
  remoteCancels: Array<{ bindAddr: string; bindPort: number }>;
  /** Client connections that have ended. */
  ended: number;
  lastClient?: Connection;
}

let servers: Server[] = [];
let connections: SshHostConnection[] = [];

afterEach(() => {
  for (const c of connections) c.shutdown();
  for (const s of servers) s.close();
  connections = [];
  servers = [];
});

async function startServer(opts: ServerOptions): Promise<{ port: number; log: ServerLog }> {
  const log: ServerLog = {
    connections: 0,
    authAttempts: [],
    ptys: [],
    windowChanges: [],
    shells: [],
    forwards: [],
    remoteForwards: [],
    remoteCancels: [],
    ended: 0
  };
  const allowedKey = opts.userKey ? utils.parseKey(opts.userKey.public) : null;

  const server = new Server({ hostKeys: [(opts.hostKey ?? HOST_KEY).private] }, client => {
    log.connections++;
    log.lastClient = client;
    // As sshd does it: one request after the other, and a port can be bound once.
    const bound = new Set<string>();
    let lastAnswer = Promise.resolve();
    const inTurn = (answer: () => void, delayMs = 0) => {
      lastAnswer = lastAnswer.then(async () => {
        if (delayMs) await sleep(delayMs);
        answer();
      });
    };
    client.on('request', (accept, reject, name, info: { bindAddr: string; bindPort: number }) => {
      const address = `${info?.bindAddr}:${info?.bindPort}`;
      if (name === 'tcpip-forward') {
        log.remoteForwards.push(info);
        inTurn(() => {
          if (opts.allowForwardIn === false || bound.has(address)) {
            reject?.();
          } else if (info.bindPort === 0) {
            accept?.(opts.assignedRemotePort ?? 45678);
          } else {
            bound.add(address);
            accept?.();
          }
        }, opts.delayForwardInMs);
        return;
      }
      if (name === 'cancel-tcpip-forward') {
        log.remoteCancels.push(info);
        inTurn(() => {
          bound.delete(address);
          accept?.();
        });
        return;
      }
      reject?.();
    });
    let keyAccepted = false;
    client.on('authentication', (ctx: AuthContext) => {
      log.authAttempts.push(ctx.method);
      const passwordMethods = (): Array<'password' | 'keyboard-interactive'> => [
        ...(opts.keyboardOnly ? [] : (['password'] as const)),
        ...(opts.keyboardPassword || opts.keyboardOnly ? (['keyboard-interactive'] as const) : [])
      ];
      if (ctx.method === 'password' && opts.password !== undefined && !opts.keyboardOnly) {
        return ctx.password === opts.password ? ctx.accept() : ctx.reject(passwordMethods());
      }
      if (
        ctx.method === 'keyboard-interactive' &&
        !keyAccepted &&
        (opts.keyboardPassword || opts.keyboardOnly)
      ) {
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], '', '', answers =>
          answers[0] === opts.password ? ctx.accept() : ctx.reject(passwordMethods())
        );
      }
      if (ctx.method === 'publickey' && allowedKey && !(allowedKey instanceof Error)) {
        const sameKey = ctx.key.data.equals(allowedKey.getPublicSSH());
        if (!sameKey) return ctx.reject();
        if (!ctx.signature) return ctx.accept(); // key probe
        if (!allowedKey.verify(ctx.blob!, ctx.signature, ctx.hashAlgo)) return ctx.reject();
        if (opts.otpAfterKey) {
          keyAccepted = true;
          return ctx.reject(['keyboard-interactive'], true);
        }
        return ctx.accept();
      }
      if (ctx.method === 'keyboard-interactive' && keyAccepted && opts.otpAfterKey) {
        return ctx.prompt([{ prompt: 'Verification code: ', echo: true }], 'OTP', '', answers =>
          // A wrong code keeps the first factor: only the code is asked again.
          answers[0] === opts.otpAfterKey ? ctx.accept() : ctx.reject(['keyboard-interactive'])
        );
      }
      const methods: Array<'password' | 'publickey' | 'keyboard-interactive'> = [];
      if (opts.password !== undefined) methods.push(...passwordMethods());
      if (opts.userKey) methods.push(keyAccepted ? 'keyboard-interactive' : 'publickey');
      ctx.reject(methods);
    });
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept();
        session.on('pty', (acceptPty, _reject, info) => {
          log.ptys.push({ cols: info.cols, rows: info.rows, term: info.term });
          acceptPty?.();
        });
        session.on('window-change', (acceptWc, _reject, info) => {
          log.windowChanges.push({ cols: info.cols, rows: info.rows });
          acceptWc?.();
        });
        session.on('shell', acceptShell => {
          const stream = acceptShell();
          log.shells.push(stream);
          stream.write('welcome\r\n');
          stream.on('data', (d: Buffer) => {
            const text = d.toString();
            if (text.includes('exit')) {
              stream.exit(3);
              stream.end();
              return;
            }
            stream.write(`echo:${text}`);
          });
        });
      });
    });
    client.on('tcpip', (accept, reject, info) => {
      log.forwards.push({ host: info.destIP, port: info.destPort });
      if (!opts.allowTcpip || !accept || !reject) return reject?.();
      const channel = accept();
      const socket = netConnect(info.destPort, info.destIP);
      channel.pipe(socket).pipe(channel);
      socket.on('error', () => channel.destroy());
      channel.on('error', () => socket.destroy());
    });
    client.on('close', () => log.ended++);
    client.on('error', () => {});
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, log };
}

// ── A renderer tab, faked ─────────────────────────────────────

class FakePort implements SessionPort {
  readonly received: SshPortMessage[] = [];
  closed = false;
  private listeners: Array<(e: { data: unknown }) => void> = [];
  private waiters: Array<() => void> = [];
  constructor(private readonly answer?: (p: SshPrompt) => SshPromptAnswer | null) {}

  postMessage(message: SshPortMessage): void {
    this.received.push(message);
    if (message.t === 'prompt' && this.answer) {
      const reply = this.answer(message.prompt);
      if (reply) {
        setImmediate(() =>
          this.send({ t: 'prompt-answer', promptId: message.promptId, answer: reply })
        );
      }
    }
    for (const w of this.waiters.splice(0)) w();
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

  get statuses(): SshSessionStatus[] {
    return this.received.flatMap(m => (m.t === 'status' ? [m.status] : []));
  }
  get prompts(): SshPrompt[] {
    return this.received.flatMap(m => (m.t === 'prompt' ? [m.prompt] : []));
  }
  get text(): string {
    return this.received
      .flatMap(m => (m.t === 'data' ? [Buffer.from(m.data).toString()] : []))
      .join('');
  }

  async until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${what}; got ${JSON.stringify(this.statuses)}`);
      }
      await new Promise<void>(resolve => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }
  hasState(state: SshSessionStatus['state']): boolean {
    return this.statuses.some(s => s.state === state);
  }
}

function makeConnection(overrides: Partial<HostConnectionDeps> = {}) {
  const known: SshKnownHost[] = [];
  const saved: Array<Omit<SshKnownHost, 'addedAt'>> = [];
  const deps: HostConnectionDeps = {
    lookupKnownHosts: async () => known,
    saveKnownHost: entry => saved.push(entry),
    reportStatus: () => {},
    onIdle: () => {},
    readFile: path => readFile(path),
    createClient: () => new Client(),
    env: { platform: process.platform },
    ...overrides
  };
  const connection = new SshHostConnection(deps);
  connections.push(connection);
  return { connection, known, saved };
}

/** Keeps the sockets that remote forwards open to their local targets. */
function recordedConnect() {
  const sockets: Socket[] = [];
  const connectNet = ((...args: Parameters<typeof netConnect>) => {
    const socket = netConnect(...args);
    sockets.push(socket);
    return socket;
  }) as typeof netConnect;
  return { sockets, connectNet };
}

function hostConfig(port: number, auth: SshHostConfig['auth']): SshHostConfig {
  return { id: 'h1', name: 'test box', kind: 'ssh', host: '127.0.0.1', port, user: 'ada', auth };
}

/** Trust a key for a specific port (the jump tests run two servers). */
const trustAt = (known: SshKnownHost[], key: { public: string }, port: number) => {
  const blob = hostKeyBlob(key);
  known.push({
    host: '127.0.0.1',
    port,
    keyType: 'ssh-ed25519',
    keyBase64: blob.toString('base64'),
    fingerprint: fingerprintOf(blob),
    addedAt: 'now'
  });
};

const trust = (known: SshKnownHost[], key: { public: string }) => {
  const blob = hostKeyBlob(key);
  known.push({
    host: '127.0.0.1',
    port: 0,
    keyType: 'ssh-ed25519',
    keyBase64: blob.toString('base64'),
    fingerprint: fingerprintOf(blob),
    addedAt: 'now'
  });
};

const acceptAndSave = (p: SshPrompt): SshPromptAnswer | null =>
  p.kind === 'hostkey-unknown' ? { kind: 'hostkey', decision: 'accept-save' } : null;

// ── Host keys ─────────────────────────────────────────────────

describe('server version', () => {
  it('rides on the ready status, so the window can show what the server runs', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection } = makeConnection();
    const tab = new FakePort(acceptAndSave);

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');

    const ready = tab.statuses.find(s => s.state === 'ready');
    // ssh2's own Server names itself `ssh2js<version>srv`.
    expect(ready && ready.state === 'ready' && ready.serverVersion).toMatch(/^ssh2js/);
  });
});

describe('host-key verification', () => {
  it('asks about an unknown host key, shows its fingerprint, and saves it when trusted', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, saved } = makeConnection();
    const tab = new FakePort(acceptAndSave);

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');

    const prompt = tab.prompts[0];
    expect(prompt.kind).toBe('hostkey-unknown');
    expect(prompt.kind === 'hostkey-unknown' && prompt.key.fingerprint).toBe(
      fingerprintOf(hostKeyBlob(HOST_KEY))
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ keyType: 'ssh-ed25519', port });
  });

  it('connects without asking when the key is already trusted', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    expect(tab.prompts).toHaveLength(0);
  });

  it('refuses a changed host key before any credentials are sent', async () => {
    const { port, log } = await startServer({ hostKey: OTHER_HOST_KEY, password: 'pw' });
    const { connection, known, saved } = makeConnection();
    trust(known, HOST_KEY);
    // The mismatch prompt offers no way to accept; the tab just acknowledges it.
    const tab = new FakePort(p =>
      p.kind === 'hostkey-mismatch' ? { kind: 'hostkey', decision: 'reject' } : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('error'), 'error');

    expect(tab.prompts[0].kind).toBe('hostkey-mismatch');
    expect(tab.hasState('ready')).toBe(false);
    expect(log.authAttempts).toEqual([]);
    expect(saved).toEqual([]);
    const error = tab.statuses.find(s => s.state === 'error');
    expect(error?.state === 'error' && error.message).toMatch(/host key has changed/i);
  });

  it('does not proceed while the trust decision is still pending', async () => {
    // Pins the ssh2 trap: a verifier that returned a Promise would be read as
    // "accept". Here the lookup never resolves, so nothing may get past kex.
    const { port, log } = await startServer({ password: 'pw' });
    const { connection } = makeConnection({ lookupKnownHosts: async () => [] });
    const tab = new FakePort(); // never answers the host-key prompt

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.prompts.length > 0, 'the host-key prompt');
    await new Promise(r => setTimeout(r, 500));

    expect(tab.hasState('ready')).toBe(false);
    expect(tab.hasState('authenticating')).toBe(false);
    expect(log.authAttempts).toEqual([]);
  });

  it('does not keep a connection whose key was accepted once for the next tab', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const { connection } = makeConnection();
    const once = () =>
      new FakePort(p =>
        p.kind === 'hostkey-unknown' ? { kind: 'hostkey', decision: 'accept-once' } : null
      );
    const config = hostConfig(port, { method: 'password', password: 'pw' });
    const first = once();
    connection.openSession('s1', config, 80, 24, first);
    await first.until(() => first.hasState('ready'), 'ready');

    connection.closeSession('s1');
    await first.until(() => log.ended === 1, 'the connection to end', 3000);

    const second = once();
    connection.openSession('s2', config, 80, 24, second);
    await second.until(() => second.hasState('ready'), 'ready');
    expect(second.prompts.map(p => p.kind)).toEqual(['hostkey-unknown']);
  });

  it('fails cleanly when the user rejects an unknown key', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const { connection, saved } = makeConnection();
    const tab = new FakePort(() => ({ kind: 'hostkey', decision: 'reject' }));

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('error'), 'error');
    expect(log.authAttempts).toEqual([]);
    expect(saved).toEqual([]);
  });
});

// ── Authentication ────────────────────────────────────────────

describe('authentication', () => {
  it('asks for the password when none is saved, and again after a wrong one', async () => {
    const { port } = await startServer({ password: 'right' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const answers = ['wrong', 'right'];
    const tab = new FakePort(p =>
      p.kind === 'password' ? { kind: 'secret', value: answers.shift() ?? null } : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', savePassword: false }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    const asked = tab.prompts.filter(p => p.kind === 'password');
    expect(asked.map(p => p.retry)).toEqual([false, true]);
    expect(asked[0].port).toBe(port);
  });

  it('says that the saved password was refused when it asks for another', async () => {
    const { port } = await startServer({ password: 'right' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort(p =>
      p.kind === 'password' ? { kind: 'secret', value: 'right' } : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'wrong' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    expect(tab.prompts.filter(p => p.kind === 'password').map(p => p.retry)).toEqual([true]);
  });

  it('gives up with a clear error when the password prompt is cancelled', async () => {
    const { port } = await startServer({ password: 'right' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort(p => (p.kind === 'password' ? { kind: 'secret', value: null } : null));

    connection.openSession('s1', hostConfig(port, { method: 'password' }), 80, 24, tab);
    await tab.until(() => tab.hasState('error'), 'error');
    const error = tab.statuses.find(s => s.state === 'error');
    expect(error?.state === 'error' && error.message).toMatch(/cancelled/i);
  });

  it('logs in with an inline private key', async () => {
    const { port } = await startServer({ userKey: USER_KEY });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession(
      's1',
      hostConfig(port, { method: 'privateKey', privateKey: USER_KEY.private }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
  });

  it('asks for the passphrase of an encrypted key, and again when it is wrong', async () => {
    const { port } = await startServer({ userKey: ENCRYPTED_USER_KEY });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const answers = ['nope', 'open sesame'];
    const tab = new FakePort(p =>
      p.kind === 'passphrase' ? { kind: 'secret', value: answers.shift() ?? null } : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'privateKey', privateKey: ENCRYPTED_USER_KEY.private }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    const asked = tab.prompts.filter(p => p.kind === 'passphrase');
    expect(asked).toHaveLength(2);
    expect(asked[1].kind === 'passphrase' && asked[1].retry).toBe(true);
  });

  it('reports a key file missing on this device by name', async () => {
    const { port } = await startServer({ userKey: USER_KEY });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession(
      's1',
      hostConfig(port, { method: 'privateKey', privateKeyPath: '~/.ssh/definitely-not-here' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('error'), 'error');
    const error = tab.statuses.find(s => s.state === 'error');
    expect(error?.state === 'error' && error.message).toMatch(
      /not found on this device: ~\/\.ssh\/definitely-not-here/
    );
  });

  it('asks for a one-time code when the server wants a second factor after the key', async () => {
    const { port } = await startServer({ userKey: USER_KEY, otpAfterKey: '123456' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort(p =>
      p.kind === 'keyboard-interactive'
        ? { kind: 'keyboard-interactive', answers: ['123456'] }
        : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'privateKey', privateKey: USER_KEY.private }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    const otp = tab.prompts.find(p => p.kind === 'keyboard-interactive');
    expect(otp?.kind === 'keyboard-interactive' && otp.prompts[0]).toEqual({
      prompt: 'Verification code: ',
      echo: true
    });
  });

  it('lets the user retype a wrong one-time code without re-sending the key or the password', async () => {
    const { port, log } = await startServer({ userKey: USER_KEY, otpAfterKey: '123456' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const codes = ['000000', '123456'];
    const tab = new FakePort(p =>
      p.kind === 'keyboard-interactive'
        ? { kind: 'keyboard-interactive', answers: [codes.shift() ?? ''] }
        : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'privateKey', privateKey: USER_KEY.private, password: 'secret' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    expect(tab.prompts.filter(p => p.kind === 'keyboard-interactive')).toHaveLength(2);
    expect(log.authAttempts.filter(m => m === 'password')).toEqual([]);
  });

  it('stops after three wrong passwords instead of guessing on through keyboard-interactive', async () => {
    const { port, log } = await startServer({ password: 'right', keyboardPassword: true });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort(p =>
      p.kind === 'password' ? { kind: 'secret', value: 'wrong' } : null
    );

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'wrong' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('error'), 'error');
    expect(log.authAttempts.filter(m => m === 'password')).toHaveLength(3);
    expect(log.authAttempts).not.toContain('keyboard-interactive');
  });

  it('answers a keyboard-interactive password prompt with the saved password', async () => {
    const { port } = await startServer({ password: 'pw', keyboardOnly: true });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    expect(tab.prompts).toHaveLength(0);
  });

  it('reports a missing agent instead of hanging', async () => {
    const { port } = await startServer({ userKey: USER_KEY });
    const { connection, known } = makeConnection({ env: { platform: 'linux' } });
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession('s1', hostConfig(port, { method: 'agent' }), 80, 24, tab);
    await tab.until(() => tab.hasState('error'), 'error');
    const error = tab.statuses.find(s => s.state === 'error');
    expect(error?.state === 'error' && error.message).toMatch(/SSH_AUTH_SOCK/);
  });
});

// ── Sessions ──────────────────────────────────────────────────

describe('sessions', () => {
  async function readySession(serverOpts: ServerOptions = { password: 'pw' }) {
    const { port, log } = await startServer(serverOpts);
    const made = makeConnection();
    trust(made.known, HOST_KEY);
    const tab = new FakePort();
    made.connection.openSession(
      's1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      100,
      30,
      tab
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    await tab.until(() => tab.text.includes('welcome'), 'the shell greeting');
    return { ...made, port, log, tab };
  }

  it('opens a pty of the tab’s size and relays keystrokes and output', async () => {
    const { tab, log } = await readySession();
    expect(log.ptys[0]).toEqual({ cols: 100, rows: 30, term: 'xterm-256color' });

    tab.send({ t: 'input', data: 'ls\r' });
    await tab.until(() => tab.text.includes('echo:ls'), 'the echoed input');
  });

  it('sends a resize to the server with rows and columns the right way round', async () => {
    const { tab, log } = await readySession();
    tab.send({ t: 'resize', cols: 132, rows: 43 });
    await new Promise(r => setTimeout(r, 300));
    expect(log.windowChanges.at(-1)).toEqual({ cols: 132, rows: 43 });
  });

  it('reports the remote exit code when the shell ends', async () => {
    const { tab } = await readySession();
    tab.send({ t: 'input', data: 'exit\r' });
    await tab.until(() => tab.hasState('closed'), 'closed');
    expect(tab.statuses.find(s => s.state === 'closed')).toMatchObject({ exitCode: 3 });
  });

  it('opens a second session over the same connection without logging in again', async () => {
    const { connection, port, log } = await readySession();
    const second = new FakePort();
    connection.openSession(
      's2',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      second
    );
    await second.until(() => second.hasState('ready'), 'second session ready');
    expect(log.connections).toBe(1);
    expect(log.shells).toHaveLength(2);
    expect(second.prompts).toHaveLength(0);
  });

  it('replays the current screen to a reattaching tab', async () => {
    const { connection, tab } = await readySession();
    tab.send({ t: 'input', data: 'hello-screen\r' });
    await tab.until(() => tab.text.includes('echo:hello-screen'), 'echo');

    const remounted = new FakePort();
    expect(connection.attach('s1', remounted)).toBe(true);
    await remounted.until(() => remounted.received.some(m => m.t === 'replay'), 'the replay');
    const replay = remounted.received.find(m => m.t === 'replay');
    expect(replay?.t === 'replay' && replay.data).toContain('echo:hello-screen');
    // The old port is dropped: one view per session.
    expect(tab.closed).toBe(true);
  });

  it('moves a login prompt to the next waiting tab when the asked one closes', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const first = new FakePort(); // never answers
    const second = new FakePort(p =>
      p.kind === 'password' ? { kind: 'secret', value: 'pw' } : null
    );
    const config = hostConfig(port, { method: 'password', savePassword: false });

    connection.openSession('s1', config, 80, 24, first);
    connection.openSession('s2', config, 80, 24, second);
    await first.until(() => first.prompts.length > 0, 'the password prompt');
    connection.closeSession('s1');

    await second.until(() => second.hasState('ready'), 'the second tab to log in');
  });

  it('tells a tab reattaching to a finished session that it has ended', async () => {
    const { connection } = makeConnection();
    const late = new FakePort();
    expect(connection.attach('gone', late)).toBe(false);
    expect(late.statuses[0]).toMatchObject({ state: 'closed' });
  });

  it('pauses the channel when the tab stops acknowledging output', async () => {
    const { tab, log } = await readySession();
    const shell = log.shells[0];
    // 1 MiB with no acks from the tab: the server must see back-pressure.
    const chunk = 'x'.repeat(64 * 1024);
    let writes = 0;
    while (writes < 16 && shell.write(chunk)) writes++;
    await tab.until(() => tab.text.length > 512 * 1024, 'most of the flood');
    const before = tab.text.length;
    await new Promise(r => setTimeout(r, 300));
    // Nothing acked → at most one more window's worth may arrive after the pause.
    expect(tab.text.length - before).toBeLessThan(256 * 1024);

    tab.send({ t: 'ack', bytes: tab.text.length });
    await tab.until(() => tab.text.length >= before + 1, 'output to resume after the ack');
  });
});

describe('connection tests', () => {
  it('authenticates and closes without opening a shell', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    connection.openSession(
      't1',
      hostConfig(port, { method: 'password', password: 'pw' }),
      80,
      24,
      tab,
      true
    );
    await tab.until(() => tab.hasState('ready'), 'ready');
    expect(log.shells).toHaveLength(0);
    expect(tab.closed).toBe(true);
    // Reported closed, so main drops it and stops the test's worker.
    expect(tab.statuses.at(-1)).toMatchObject({ state: 'closed' });
  });
});

describe('jump hosts', () => {
  const BASTION_KEY = generateTestKeyPair();

  async function twoServers(bastionOpts: Partial<ServerOptions> = {}) {
    const target = await startServer({ password: 'pw' });
    const bastion = await startServer({
      hostKey: BASTION_KEY,
      password: 'jump-pw',
      allowTcpip: true,
      ...bastionOpts
    });
    const bastionConfig: SshHostConfig = {
      ...hostConfig(bastion.port, { method: 'password', password: 'jump-pw' }),
      id: 'bastion',
      name: 'bastion'
    };
    const targetConfig: SshHostConfig = {
      ...hostConfig(target.port, { method: 'password', password: 'pw' }),
      jumpHostId: 'bastion',
      jump: bastionConfig
    };
    return { target, bastion, targetConfig };
  }

  /** A known-hosts lookup that answers per host:port, like the real table. */
  function perPortKnown(entries: SshKnownHost[]) {
    return makeConnection({
      lookupKnownHosts: async (_host, port) => entries.filter(e => e.port === port)
    });
  }

  it('reaches the target through the jump host and opens a shell there', async () => {
    const { target, bastion, targetConfig } = await twoServers();
    const known: SshKnownHost[] = [];
    trustAt(known, BASTION_KEY, bastion.port);
    trustAt(known, HOST_KEY, target.port);
    const { connection } = perPortKnown(known);
    const tab = new FakePort();

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'ready');
    await tab.until(() => tab.text.includes('welcome'), 'the target shell');

    expect(bastion.log.forwards).toEqual([{ host: '127.0.0.1', port: target.port }]);
    expect(bastion.log.shells).toHaveLength(0);
    expect(target.log.shells).toHaveLength(1);
    expect(tab.prompts).toHaveLength(0);
  });

  it('checks each hop’s key, jump host first, and says which host it is about', async () => {
    const { target, bastion, targetConfig } = await twoServers();
    const { connection } = perPortKnown([]);
    const tab = new FakePort(acceptAndSave);

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'ready');
    const asked = tab.prompts.map(p => (p.kind === 'hostkey-unknown' ? p.port : null));
    expect(asked).toEqual([bastion.port, target.port]);
  });

  it('fails with the jump host named, and never reaches the target, when its login fails', async () => {
    const { target, targetConfig } = await twoServers({ password: 'other' });
    const { connection } = perPortKnown([]);
    const tab = new FakePort(p =>
      p.kind === 'hostkey-unknown'
        ? { kind: 'hostkey', decision: 'accept-once' }
        : p.kind === 'password'
          ? { kind: 'secret', value: null }
          : null
    );

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('error'), 'error');
    expect(target.log.connections).toBe(0);
    // The only password prompt was the bastion's.
    const pw = tab.prompts.filter(p => p.kind === 'password');
    expect(pw.every(p => p.kind === 'password' && p.host === '127.0.0.1')).toBe(true);
  });

  it('closes the jump connection when the target session ends', async () => {
    const { target, bastion, targetConfig } = await twoServers();
    const known: SshKnownHost[] = [];
    trustAt(known, BASTION_KEY, bastion.port);
    trustAt(known, HOST_KEY, target.port);
    const { connection } = perPortKnown(known);
    const tab = new FakePort();

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'ready');
    connection.shutdown();
    await tab.until(() => bastion.log.ended === 1, 'the jump connection to end', 5000);
  });

  it('closes the jump connection when the target ends on its own', async () => {
    const { target, bastion, targetConfig } = await twoServers();
    const known: SshKnownHost[] = [];
    trustAt(known, BASTION_KEY, bastion.port);
    trustAt(known, HOST_KEY, target.port);
    const { connection } = perPortKnown(known);
    const tab = new FakePort();

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'ready');
    tab.send({ t: 'input', data: 'exit\r' }); // the target shell exits…
    await tab.until(() => tab.hasState('closed'), 'the shell to end');
    // …the idle grace period ends the target connection, and the jump with it.
    await tab.until(() => bastion.log.ended === 1, 'the jump connection to end', 15_000);
  });

  it('goes through a chain of two jump hosts', async () => {
    const OUTER_KEY = generateTestKeyPair();
    const { target, bastion, targetConfig } = await twoServers();
    const outer = await startServer({ hostKey: OUTER_KEY, password: 'outer-pw', allowTcpip: true });
    const known: SshKnownHost[] = [];
    trustAt(known, OUTER_KEY, outer.port);
    trustAt(known, BASTION_KEY, bastion.port);
    trustAt(known, HOST_KEY, target.port);
    const { connection } = perPortKnown(known);
    const tab = new FakePort();
    const chained: SshHostConfig = {
      ...targetConfig,
      jump: {
        ...targetConfig.jump!,
        jumpHostId: 'outer',
        jump: {
          ...hostConfig(outer.port, { method: 'password', password: 'outer-pw' }),
          id: 'outer',
          name: 'outer'
        }
      }
    };

    connection.openSession('s1', chained, 80, 24, tab);
    await tab.until(() => tab.text.includes('welcome'), 'the target shell');
    expect(outer.log.forwards).toEqual([{ host: '127.0.0.1', port: bastion.port }]);
    expect(bastion.log.forwards).toEqual([{ host: '127.0.0.1', port: target.port }]);
    expect(tab.text).toContain('Connecting to jump host outer');
  });

  it('reports a jump host that cannot reach the target', async () => {
    const { bastion, targetConfig } = await twoServers({ allowTcpip: false });
    const known: SshKnownHost[] = [];
    trustAt(known, BASTION_KEY, bastion.port);
    const { connection } = perPortKnown(known);
    const tab = new FakePort();

    connection.openSession('s1', targetConfig, 80, 24, tab);
    await tab.until(() => tab.hasState('error'), 'error');
    const error = tab.statuses.find(s => s.state === 'error');
    expect(error?.state === 'error' && error.message).toMatch(/bastion could not reach/);
  });
});

describe('local port forwarding', () => {
  /** A TCP echo server standing in for a database behind the SSH host. */
  async function echoServer() {
    const server = netServer(sock => sock.pipe(sock));
    servers.push(server as unknown as Server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }

  /** A port that is free right now. */
  async function freePort() {
    const probe = netServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise(resolve => probe.close(resolve));
    return port;
  }

  const roundTrip = (port: number, text: string) =>
    new Promise<string>((resolve, reject) => {
      const sock = netConnect(port, '127.0.0.1', () => sock.write(text));
      sock.once('data', d => {
        resolve(d.toString());
        sock.destroy();
      });
      sock.once('error', reject);
    });

  it('carries a local port to the remote service while the host is connected', async () => {
    const { port, log } = await startServer({ password: 'pw', allowTcpip: true });
    const echoPort = await echoServer();
    const localPort = await freePort();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();
    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      forwards: [{ id: 'f1', localPort, remoteHost: '127.0.0.1', remotePort: echoPort }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(() => tab.received.some(m => m.t === 'forwards'), 'the forwards report');
    expect(await roundTrip(localPort, 'ping')).toBe('ping');
    expect(log.forwards).toContainEqual({ host: '127.0.0.1', port: echoPort });

    // Gone with the connection: the local port stops answering.
    connection.shutdown();
    await new Promise(r => setTimeout(r, 100));
    await expect(roundTrip(localPort, 'ping')).rejects.toThrow();
  });

  it('reports a local port that is already taken, and keeps the terminal working', async () => {
    const { port } = await startServer({ password: 'pw', allowTcpip: true });
    const busy = netServer();
    servers.push(busy as unknown as Server);
    await new Promise<void>(resolve => busy.listen(0, '127.0.0.1', resolve));
    const taken = (busy.address() as AddressInfo).port;
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();
    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      forwards: [{ id: 'f1', localPort: taken, remoteHost: '127.0.0.1', remotePort: 1 }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () => tab.received.some(m => m.t === 'forwards' && m.forwards.some(f => f.state === 'error')),
      'the error report'
    );
    const report = tab.received.filter(m => m.t === 'forwards').at(-1);
    expect(report?.t === 'forwards' && report.forwards[0].error).toMatch(/already in use/);
    // A failed forward is reported, not fatal: the shell still opens.
    await tab.until(() => tab.hasState('ready'), 'the shell');
    // And tearing down a forward that never started listening is harmless.
    expect(() => connection.shutdown()).not.toThrow();
  });

  /** A host with one forward and a terminal, and a way to open another terminal after the host was edited. */
  async function connectedHost() {
    const { port } = await startServer({ password: 'pw', allowTcpip: true });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const first = {
      id: 'f1',
      localPort: await freePort(),
      remoteHost: '127.0.0.1',
      remotePort: echoPort
    };
    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      forwards: [first]
    };
    let opened = 0;
    const open = async (settings: Partial<SshHostConfig>) => {
      const tab = new FakePort();
      connection.openSession(`s${(opened += 1)}`, { ...config, ...settings }, 80, 24, tab);
      await tab.until(() => tab.received.some(m => m.t === 'forwards'), 'the forwards report');
      const states = () => {
        const report = tab.received.filter(m => m.t === 'forwards').at(-1);
        return report?.t === 'forwards' ? report.forwards.map(f => [f.id, f.state]) : [];
      };
      return { tab, states };
    };
    return { open, first, echoPort };
  }

  it('starts a forward that was added while the host is connected, and leaves the others alone', async () => {
    const { open, first, echoPort } = await connectedHost();
    const earlier = await open({});
    const through = netConnect(first.localPort, '127.0.0.1');
    await new Promise(resolve => through.once('connect', resolve));

    const added = {
      id: 'f2',
      localPort: await freePort(),
      remoteHost: '127.0.0.1',
      remotePort: echoPort
    };
    const later = await open({ forwards: [first, added] });
    const both = [
      ['f1', 'listening'],
      ['f2', 'listening']
    ];
    expect(later.states()).toEqual(both);
    expect(earlier.states()).toEqual(both);
    expect(await roundTrip(added.localPort, 'ping')).toBe('ping');

    const answer = new Promise(resolve => through.once('data', d => resolve(d.toString())));
    through.write('still here');
    expect(await answer).toBe('still here');
    through.destroy();
  });

  it('takes the forward of a terminal that joins while the host still logs in', async () => {
    const { open, first, echoPort } = await connectedHost();
    const added = {
      id: 'f2',
      localPort: await freePort(),
      remoteHost: '127.0.0.1',
      remotePort: echoPort
    };
    const [, joined] = await Promise.all([open({}), open({ forwards: [first, added] })]);
    expect(joined.states().map(([id]) => id)).toEqual(['f1', 'f2']);
    expect(await roundTrip(added.localPort, 'ping')).toBe('ping');
  });

  it('ends a forward that was removed, and moves one that was changed', async () => {
    const { open, first } = await connectedHost();
    await open({});
    const through = netConnect(first.localPort, '127.0.0.1');
    await new Promise(resolve => through.once('connect', resolve));
    const ended = new Promise(resolve => through.once('close', resolve));

    const other = netServer(sock => sock.end('the other service'));
    servers.push(other as unknown as Server);
    await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
    const moved = { ...first, remotePort: (other.address() as AddressInfo).port };
    expect((await open({ forwards: [moved] })).states()).toEqual([['f1', 'listening']]);
    await ended;
    expect(await roundTrip(first.localPort, 'ping')).toBe('the other service');

    const onSamePort = { id: 'd1', localPort: first.localPort };
    const proxied = await open({ forwards: [], dynamicForwards: [onSamePort] });
    expect(proxied.states()).toEqual([['d1', 'listening']]);
    // The version, one method, no login: a SOCKS5 proxy answers in kind.
    expect(await roundTrip(first.localPort, '\x05\x01\x00')).toBe('\x05\x00');

    await open({ forwards: [] });
    await expect(roundTrip(first.localPort, 'ping')).rejects.toThrow();
  });

  it('does not answer on IPv6 for a forward that could not start', async () => {
    const { open } = await connectedHost();
    const busy = netServer();
    servers.push(busy as unknown as Server);
    await new Promise<void>(resolve => busy.listen(0, '127.0.0.1', resolve));
    const localPort = (busy.address() as AddressInfo).port;
    const onIpv6 = () =>
      new Promise((resolve, reject) => {
        const socket = netConnect(localPort, '::1', () => resolve('connected'));
        socket.once('connect', () => socket.destroy());
        socket.once('error', reject);
      });
    for (const settings of [
      { forwards: [{ id: 'f1', localPort, remoteHost: '127.0.0.1', remotePort: 1 }] },
      { forwards: [], dynamicForwards: [{ id: 'd1', localPort }] }
    ]) {
      const tab = await open(settings);
      await tab.tab.until(() => tab.states()[0]?.[1] === 'error', 'the error report');
      await expect(onIpv6()).rejects.toThrow();
    }
  });

  it('tries a forward again that found its port taken', async () => {
    const { open, echoPort } = await connectedHost();
    const busy = netServer();
    await new Promise<void>(resolve => busy.listen(0, '127.0.0.1', resolve));
    const taken = (busy.address() as AddressInfo).port;
    const forwards = [
      { id: 'f2', localPort: taken, remoteHost: '127.0.0.1', remotePort: echoPort }
    ];
    const earlier = await open({ forwards });
    await earlier.tab.until(() => earlier.states()[0]?.[1] === 'error', 'the error report');

    await new Promise(resolve => busy.close(resolve));
    await open({ forwards });
    expect(await roundTrip(taken, 'ping')).toBe('ping');
  });

  it('does not start forwards meant for another server on this one', async () => {
    const { open, first, echoPort } = await connectedHost();
    await open({});
    const added = {
      id: 'f2',
      localPort: await freePort(),
      remoteHost: '127.0.0.1',
      remotePort: echoPort
    };
    const later = await open({ host: '127.0.0.2', forwards: [added] });
    expect(later.states()).toEqual([['f1', 'listening']]);
    await expect(roundTrip(added.localPort, 'ping')).rejects.toThrow();
    expect(await roundTrip(first.localPort, 'ping')).toBe('ping');
  });
});

describe('remote port forwarding (-R)', () => {
  async function echoServer() {
    const server = netServer(sock => sock.pipe(sock));
    servers.push(server as unknown as Server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }

  async function freePort() {
    const probe = netServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise(resolve => probe.close(resolve));
    return port;
  }

  function simulateRemoteInbound(
    serverLog: ServerLog,
    destAddr: string,
    destPort: number
  ): Promise<ServerChannel> {
    return new Promise((resolve, reject) => {
      if (!serverLog.lastClient) {
        reject(new Error('No active client connected to server'));
        return;
      }
      serverLog.lastClient.forwardOut(
        destAddr,
        destPort,
        '127.0.0.1',
        54321,
        (err?: Error, channel?: ServerChannel) => {
          if (err || !channel) {
            reject(err ?? new Error('forwardOut failed'));
          } else {
            (channel as unknown as { server: boolean }).server = false;
            resolve(channel);
          }
        }
      );
    });
  }

  it('refuses to bridge to a non-loopback target that was never confirmed', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    // 192.0.2.10 (TEST-NET-1) stands for a LAN host: only loopback targets are allowed without
    // an explicit confirmation on the rule.
    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf-lan', remotePort: 9191, targetHost: '192.0.2.10', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    // The server asks Darang to open a channel for the forwarded port: it must be rejected, not
    // dialled (192.0.2.10 is TEST-NET-1; a dial would hang for the 5 s connect timeout instead).
    const started = Date.now();
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9191)).rejects.toBeTruthy();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('registers forwardIn, bridges incoming channel to local echo server, and supports half-close', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf1', remotePort: 9090, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    expect(log.remoteForwards).toContainEqual({ bindAddr: '127.0.0.1', bindPort: 9090 });

    // Simulate incoming connection on remote port 9090
    const channel = await simulateRemoteInbound(log, '127.0.0.1', 9090);

    // Verify echo round trip with real half-close: send, channel.end(), assert full echo arrives
    let echo = '';
    channel.on('data', (chunk: Buffer) => {
      echo += chunk.toString();
    });
    const finished = new Promise<void>(resolve => {
      channel.on('end', resolve);
      channel.on('close', resolve);
    });

    channel.write('hello from remote');
    channel.end();

    await finished;
    expect(echo).toBe('hello from remote');
  });

  it('rejects incoming channels to unknown remote ports', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf1', remotePort: 9090, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    // Attempt inbound channel to an unconfigured port 9999
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9999)).rejects.toThrow();
  });

  it('rejects incoming channels when local target connect fails', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const unassignedPort = await freePort();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf1', remotePort: 9090, targetHost: '127.0.0.1', targetPort: unassignedPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    // Inbound channel to 9090 will fail to connect to local target unassignedPort -> reject()
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9090)).rejects.toThrow();
  });

  it('allocates dynamic remote port (remotePort: 0) and reports actualRemotePort in status', async () => {
    const assignedPort = 44556;
    const { port, log } = await startServer({ password: 'pw', assignedRemotePort: assignedPort });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [{ id: 'rf0', remotePort: 0, targetHost: '127.0.0.1', targetPort: echoPort }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(
              f =>
                f.type === 'remote' &&
                f.state === 'listening' &&
                f.actualRemotePort === assignedPort
            )
        ),
      'remote forward with allocated port'
    );

    expect(log.remoteForwards).toContainEqual({ bindAddr: '127.0.0.1', bindPort: 0 });

    // Inbound channel to the dynamically allocated port bridges successfully
    const channel = await simulateRemoteInbound(log, '127.0.0.1', assignedPort);
    channel.write('dynamic port ping');
    const echo = await new Promise<Buffer>(r => channel.once('data', r));
    expect(echo.toString()).toBe('dynamic port ping');
    channel.end();
  });

  it('calls unforwardIn on stop with the allocated port and destroys active sockets', async () => {
    const assignedPort = 44557;
    const { port, log } = await startServer({ password: 'pw', assignedRemotePort: assignedPort });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [{ id: 'rf0', remotePort: 0, targetHost: '127.0.0.1', targetPort: echoPort }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(
              f =>
                f.type === 'remote' &&
                f.state === 'listening' &&
                f.actualRemotePort === assignedPort
            )
        ),
      'remote forward listening'
    );

    const channel = await simulateRemoteInbound(log, '127.0.0.1', assignedPort);
    channel.resume();
    let channelClosed = false;
    channel.on('close', () => {
      channelClosed = true;
    });

    // Shutdown connection
    connection.shutdown();

    // Check unforwardIn was called with allocatedPort
    await vi.waitFor(() =>
      expect(log.remoteCancels).toContainEqual({ bindAddr: '127.0.0.1', bindPort: assignedPort })
    );

    // Active channel is destroyed
    await vi.waitFor(() => expect(channelClosed).toBe(true));
  });

  it.each([0, 150])(
    'moves a remote forward to another target (server answers after %i ms)',
    async delayForwardInMs => {
      const { port, log } = await startServer({ password: 'pw', delayForwardInMs });
      const { sockets, connectNet } = recordedConnect();
      const { connection, known } = makeConnection({ connectNet });
      trust(known, HOST_KEY);
      const rule = { id: 'rf1', remotePort: 9091, targetHost: '127.0.0.1', targetPort: 1 };
      const config = hostConfig(port, { method: 'password', password: 'pw' });
      const first = new FakePort();
      connection.openSession('s1', { ...config, remoteForwards: [rule] }, 80, 24, first);
      await first.until(() => first.hasState('ready'), 'session ready');

      const targetPort = await echoServer();
      const tab = new FakePort();
      const remoteForwards = [{ ...rule, targetPort }];
      connection.openSession('s2', { ...config, remoteForwards }, 80, 24, tab);
      await tab.until(
        () => tab.received.some(m => m.t === 'forwards' && m.forwards.length > 0),
        'the forwards report'
      );
      const report = tab.received.filter(m => m.t === 'forwards').at(-1);
      expect(report?.t === 'forwards' && report.forwards[0]).toMatchObject({
        targetPort,
        state: 'listening'
      });
      await simulateRemoteInbound(log, '127.0.0.1', 9091);
      expect(sockets.map(socket => socket.remotePort)).toEqual([targetPort]);
    }
  );

  it('ignores stale forwardIn reply of a removed forward and immediately unforwards it', async () => {
    const { port, log } = await startServer({ password: 'pw', delayForwardInMs: 150 });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf1', remotePort: 9091, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'session ready');

    // The rule is removed while the server has not answered its request yet.
    connection.openSession('s2', { ...config, remoteForwards: [] }, 80, 24, new FakePort());

    // The late answer is undone on the server, and never shown as listening.
    await vi.waitFor(() =>
      expect(log.remoteCancels).toContainEqual({ bindAddr: '127.0.0.1', bindPort: 9091 })
    );

    const forwardsMessages = tab.received.filter(m => m.t === 'forwards');
    const everListening = forwardsMessages.some(
      m => m.t === 'forwards' && m.forwards.some(f => f.state === 'listening')
    );
    expect(everListening).toBe(false);
  });

  it('does not leak "tcp connection" listener when forwards are applied again, or end', async () => {
    const { port } = await startServer({ password: 'pw' });
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [{ id: 'rf1', remotePort: 9092, targetHost: '127.0.0.1', targetPort: 8080 }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(() => tab.hasState('ready'), 'session ready');

    const client = (connection as unknown as { client: Client }).client;
    expect(client.listenerCount('tcp connection')).toBe(1);

    // Another terminal applies the forwards again, with a new one.
    const second = { id: 'rf2', remotePort: 9093, targetHost: '127.0.0.1', targetPort: 8080 };
    const later = new FakePort();
    const remoteForwards = [...(config.remoteForwards ?? []), second];
    connection.openSession('s2', { ...config, remoteForwards }, 80, 24, later);
    await later.until(() => later.hasState('ready'), 'the second session');
    expect(client.listenerCount('tcp connection')).toBe(1);

    connection.shutdown();
    expect(client.listenerCount('tcp connection')).toBe(0);
  });

  it('does not route incoming channels to a remote forward whose bind failed', async () => {
    const { port, log } = await startServer({ password: 'pw', allowForwardIn: false });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf-fail', remotePort: 9093, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m => m.t === 'forwards' && m.forwards.some(f => f.id === 'rf-fail' && f.state === 'error')
        ),
      'forward failed'
    );

    // Incoming channel to 9093 must be rejected because forward is in 'failed' state, not 'listening'
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9093)).rejects.toThrow();

    connection.shutdown();
  });

  it('delivers to a rule bound as "localhost" and leaves actualRemotePort unset for a fixed port', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        {
          id: 'rf-local',
          remotePort: 9096,
          remoteBindAddress: 'localhost',
          targetHost: '127.0.0.1',
          targetPort: echoPort
        }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );
    const listening = tab.received
      .filter(m => m.t === 'forwards')
      .flatMap(m => m.forwards)
      .find(f => f.type === 'remote' && f.state === 'listening');
    expect(listening?.type).toBe('remote');
    expect(listening && 'actualRemotePort' in listening && listening.actualRemotePort).toBeFalsy();

    // ssh2 only surfaces channels whose destIP is the address the rule bound, so 'localhost'
    // is the one spelling that can arrive here (the equivalences live in loopback.test.ts).
    const channel = await simulateRemoteInbound(log, 'localhost', 9096);
    channel.write('hi');
    const echo = await new Promise<Buffer>(r => channel.once('data', r));
    expect(echo.toString()).toBe('hi');
    channel.end();

    connection.shutdown();
  });

  it('handles two rules on one port with different bind addresses and defaults omitted bind address to 127.0.0.1', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort1 = await echoServer();
    const echoPort2 = await echoServer();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        // Omitted remoteBindAddress -> defaults to 127.0.0.1
        { id: 'rf-loopback', remotePort: 9094, targetHost: '127.0.0.1', targetPort: echoPort1 },
        // Wildcard bind address
        {
          id: 'rf-wildcard',
          remotePort: 9094,
          remoteBindAddress: '0.0.0.0',
          targetHost: '127.0.0.1',
          targetPort: echoPort2
        }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.filter(f => f.type === 'remote' && f.state === 'listening').length === 2
        ),
      'both remote forwards listening'
    );

    // Verify binding requests sent to server: rf-loopback defaulted to 127.0.0.1
    expect(log.remoteForwards).toContainEqual({ bindAddr: '127.0.0.1', bindPort: 9094 });
    expect(log.remoteForwards).toContainEqual({ bindAddr: '0.0.0.0', bindPort: 9094 });

    // Incoming with destIP '127.0.0.1' should match the specific 127.0.0.1 rule (echoPort1)
    const channel1 = await simulateRemoteInbound(log, '127.0.0.1', 9094);
    channel1.write('ping loopback');
    const echo1 = await new Promise<Buffer>(r => channel1.once('data', r));
    expect(echo1.toString()).toBe('ping loopback');
    channel1.end();

    // Incoming with destIP '0.0.0.0' should match the wildcard 0.0.0.0 rule (echoPort2)
    const channel2 = await simulateRemoteInbound(log, '0.0.0.0', 9094);
    channel2.write('ping wildcard');
    const echo2 = await new Promise<Buffer>(r => channel2.once('data', r));
    expect(echo2.toString()).toBe('ping wildcard');
    channel2.end();

    // Incoming to an unconfigured destPort is rejected
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9999)).rejects.toThrow();

    connection.shutdown();
  });

  it('ends a socket that still connects when its remote forward is removed', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    // Sockets that never get an answer.
    const sockets: Socket[] = [];
    const connectNet = (() => {
      const socket = new Socket();
      sockets.push(socket);
      return socket;
    }) as typeof netConnect;
    const { connection, known } = makeConnection({ connectNet });
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [{ id: 'rf-hung', remotePort: 9097, targetHost: '127.0.0.1', targetPort: 1 }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    const inbound = simulateRemoteInbound(log, '127.0.0.1', 9097).then(
      () => 'opened',
      () => 'refused'
    );

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(sockets[0].destroyed).toBe(false);
    connection.openSession('s2', { ...config, remoteForwards: [] }, 80, 24, new FakePort());
    expect(sockets[0].destroyed).toBe(true);
    expect(await inbound).toBe('refused');

    connection.shutdown();
  });

  it('destroys local socket if accept() throws when handling incoming channel', async () => {
    const { port } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    const { sockets, connectNet } = recordedConnect();
    const { connection, known } = makeConnection({ connectNet });
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf-accept-err', remotePort: 9098, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    const client = (connection as unknown as { client: Client }).client;
    let thrown = false;

    // Simulate inbound directly on the client with an accept() that throws
    client.emit(
      'tcp connection',
      { destIP: '127.0.0.1', destPort: 9098, srcIP: '127.0.0.1', srcPort: 12345 },
      () => {
        thrown = true;
        throw new Error('channel table full');
      },
      () => {}
    );

    await vi.waitFor(() => expect(thrown).toBe(true));
    expect(sockets).toHaveLength(1);
    expect(sockets[0].destroyed).toBe(true);

    connection.shutdown();
  });

  it('rejects inbound channel if resolved address is not loopback and allowNonLoopbackTarget is false', async () => {
    const { port, log } = await startServer({ password: 'pw' });
    const echoPort = await echoServer();
    let overrideRemoteAddress = true;
    const { connection, known } = makeConnection({
      connectNet: ((...args: Parameters<typeof netConnect>) => {
        const sock = netConnect(...args);
        if (overrideRemoteAddress) {
          Object.defineProperty(sock, 'remoteAddress', {
            configurable: true,
            get() {
              return '198.51.100.1';
            }
          });
        }
        return sock;
      }) as typeof netConnect
    });
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      remoteForwards: [
        { id: 'rf-resolved', remotePort: 9099, targetHost: '127.0.0.1', targetPort: echoPort }
      ]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'remote' && f.state === 'listening')
        ),
      'remote forward listening'
    );

    // When remoteAddress resolves to non-loopback, channel is rejected
    await expect(simulateRemoteInbound(log, '127.0.0.1', 9099)).rejects.toThrow();

    // Now turn off the non-loopback override, inbound connects cleanly
    overrideRemoteAddress = false;
    const channel = await simulateRemoteInbound(log, '127.0.0.1', 9099);
    channel.write('ok');
    const echo = await new Promise<Buffer>(r => channel.once('data', r));
    expect(echo.toString()).toBe('ok');
    channel.end();

    connection.shutdown();
  });
});

describe('dynamic port forwarding (-D / SOCKS5)', () => {
  async function echoServer() {
    const server = netServer(sock => sock.pipe(sock));
    servers.push(server as unknown as Server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  }

  async function freePort() {
    const probe = netServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise(resolve => probe.close(resolve));
    return port;
  }

  it('tunnels traffic through the SSH host end to end via SOCKS5 proxy', async () => {
    const { port, log } = await startServer({ password: 'pw', allowTcpip: true });
    const echoPort = await echoServer();
    const socksPort = await freePort();
    const { connection, known } = makeConnection();
    trust(known, HOST_KEY);
    const tab = new FakePort();

    const config: SshHostConfig = {
      ...hostConfig(port, { method: 'password', password: 'pw' }),
      dynamicForwards: [{ id: 'df1', localPort: socksPort }]
    };

    connection.openSession('s1', config, 80, 24, tab);
    await tab.until(
      () =>
        tab.received.some(
          m =>
            m.t === 'forwards' &&
            m.forwards.some(f => f.type === 'dynamic' && f.state === 'listening')
        ),
      'dynamic forward listening'
    );

    // Connect to SOCKS5 proxy on localPort
    const client = netConnect(socksPort, '127.0.0.1');
    await new Promise<void>(r => client.once('connect', r));

    // SOCKS5 greeting
    client.write(Buffer.from([0x05, 0x01, 0x00]));
    const greetingReply = await new Promise<Buffer>(r => client.once('data', r));
    expect(greetingReply).toEqual(Buffer.from([0x05, 0x00]));

    // SOCKS5 CONNECT to 127.0.0.1:echoPort
    const req = Buffer.from([
      0x05,
      0x01,
      0x00,
      0x01,
      127,
      0,
      0,
      1,
      (echoPort >> 8) & 0xff,
      echoPort & 0xff
    ]);
    client.write(req);

    const connectReply = await new Promise<Buffer>(r => client.once('data', r));
    expect(connectReply[1]).toBe(0x00); // SOCKS success

    // Send payload through tunnel to echo server
    client.write('echo via socks5 tunnel');
    const echo = await new Promise<Buffer>(r => client.once('data', r));
    expect(echo.toString()).toBe('echo via socks5 tunnel');

    expect(log.forwards).toContainEqual({ host: '127.0.0.1', port: echoPort });

    client.destroy();
    connection.shutdown();
  });
});
