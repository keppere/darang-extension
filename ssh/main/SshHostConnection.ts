import type { Duplex } from 'stream';
import { connect as netConnect, createServer, type Server, type Socket } from 'net';
import { utils } from 'ssh2';
import type {
  AuthHandlerMiddleware,
  ConnectConfig,
  KeyboardInteractiveCallback,
  Prompt,
  Client
} from 'ssh2';
import type {
  SshAgentOpenOutcome,
  SshAgentOutcome,
  SshAgentRequest,
  SshForwardState,
  SshHostConfig,
  SshKnownHost,
  SshPrompt,
  SshPromptAnswer,
  SshRemoteForward,
  SshSessionStatus
} from '@ext/ssh/shared/types';
import { SSH_HOST_DEFAULTS } from '@ext/ssh/shared/types';
import { bridgeStreams, createSocksServer } from './socksServer';
import { isLoopbackHost } from '@shared/utils/localConnection';
import { bindAddressMatches, isLoopbackAddress } from '../shared/loopback';
import { algorithmsFor, decideHostKey, hostKeyInfo } from './hostKeys';
import { resolveKeyPath } from '@host/main/keyPath';
import { jumpChainOf } from '../shared/jumpChain';
import { DEFAULT_SCROLLBACK, ShellSession } from './ShellSession';
import type { SessionBase, SessionPort } from './SessionBase';
import { MonitorSession } from './monitor/MonitorSession';
import { channelError } from '../shared/channelError';
import { noDelay } from './noDelay';
import { SftpSession } from './sftp/SftpSession';
import { AgentSession } from './agent/AgentSession';
import { TransferQueue } from './sftp/TransferQueue';
import { isPasswordPrompt, sanitizeServerText } from '../shared/sanitize';
import { readServerVersion } from './serverVersion';
import { errorMessage } from '@shared/utils/errors';

export interface HostConnectionDeps {
  lookupKnownHosts(host: string, port: number): Promise<SshKnownHost[]>;
  saveKnownHost(entry: Omit<SshKnownHost, 'addedAt'>): void;
  reportStatus(sessionId: string, status: SshSessionStatus): void;
  /** The connection ended and no session is left: the worker may be stopped. */
  onIdle(): void;
  readFile(path: string): Promise<Buffer>;
  /** A warning about a key file's permissions, shown on the terminal; null when fine. */
  keyFileWarning?(path: string): Promise<string | null>;
  createClient(): Client;
  connectNet?: typeof netConnect;
  env: { SSH_AUTH_SOCK?: string; platform: NodeJS.Platform };
}

/** How long a handshake may take while the user is not being asked anything. */
export const HANDSHAKE_TIMEOUT_MS = 30_000;
/** How long the connection stays up after its last session closes, so close-then-reopen doesn't redial. */
export const IDLE_GRACE_MS = 10_000;
const MAX_ATTEMPTS = 3;

/** One host's login in progress — the target, or a jump host on the way to it. */
interface Login {
  config: SshHostConfig;
  password: string | null;
  attempts: { password: number; keyboard: number; publickey: number; agent: number };
  keyboardPasswordUsed: boolean;
  /**
   * The server accepted a first factor and wants another. Every later round
   * stays in the second-factor branch — ssh2 reports a failed one-time code
   * with `partialSuccess: false`, and falling back to the primary method there
   * would submit the saved password as the code, or give up after one typo.
   */
  secondFactor: boolean;
}

/** A channel through `client` to host:port — ssh2 answers through the callback. */
function forwardTo(client: Client, host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (err, stream) =>
      err ? reject(err) : resolve(stream as unknown as Duplex)
    );
  });
}

type AuthAttempt =
  | { type: 'password'; username: string; password: string }
  | { type: 'publickey'; username: string; key: Buffer | string; passphrase?: string }
  | { type: 'agent'; username: string; agent: string }
  | { type: 'keyboard-interactive'; username: string; prompt: KeyboardInteractivePrompt };

type KeyboardInteractivePrompt = (
  name: string,
  instructions: string,
  lang: string,
  prompts: Prompt[],
  finish: KeyboardInteractiveCallback
) => void;

/**
 * One SSH connection to one host, and every terminal session on it.
 *
 * Sessions multiplex as channels over a single ssh2 `Client`: a second tab on
 * the same host ("duplicate session") opens another shell without dialing or
 * authenticating again. Prompts raised while connecting — host key, password,
 * passphrase, keyboard-interactive — go to the session that is waiting on the
 * connection first.
 *
 * ssh2 treats any non-undefined return from `hostVerifier` and `authHandler` as
 * the answer itself. Both are therefore plain functions that return nothing and
 * answer through the callback: an `async` function would hand ssh2 a Promise,
 * which it would take as "accept this host key" — silently disabling MITM
 * protection.
 */
export class SshHostConnection {
  private client: Client | null = null;
  private state: 'idle' | 'connecting' | 'ready' | 'ended' = 'idle';
  private readonly sessions = new Map<string, SessionBase>();
  /** Sessions waiting for the connection before their shell can open. */
  private waiting: SessionBase[] = [];
  private readonly testOnly = new Set<string>();
  private config: SshHostConfig | null = null;
  /** Why the connection failed, in words for the user — set before ssh2's own error arrives. */
  private failure: string | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private openPrompts = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** A host key was accepted for this connection only, so the connection is not kept for the next tab. */
  private trustedOnce = false;
  /** Hosts the connection goes through (ProxyJump), outermost first. */
  private jumpClients: Client[] = [];
  /** One per host being logged in to; dropped once the target is up. */
  private logins: Login[] = [];
  /** Local port forwards (ssh -L), running while the connection is up. */
  private forwardServers: Array<{ server: Server; sockets: Set<Socket> }> = [];
  private forwardStates: SshForwardState[] = [];
  /** The ssh2 client that holds the current forwards (-R listeners and 'tcp connection'). */
  private forwardingClient: Client | null = null;
  /** Active local sockets for remote forwards (-R), destroyed on teardown. */
  private remoteSockets = new Set<Socket>();
  /** Generation counter to ignore stale forwardIn callbacks and unforward immediately if stopped. */
  private forwardGeneration = 0;
  /** Active listener for ssh2 'tcp connection' to prevent listener leaks across starts. */
  private tcpConnectionListener:
    | ((
        details: { destIP: string; destPort: number; srcIP: string; srcPort: number },
        accept: () => Duplex,
        reject: () => void
      ) => void)
    | null = null;
  /** The host's port forwards were started for this connection (not for a headless dial). */
  private forwardsStarted = false;
  /** Every SFTP tab's transfers, on one channel of their own (created on first use). */
  private transferQueue: TransferQueue | null = null;

  constructor(private readonly deps: HostConnectionDeps) {}

  get sessionCount(): number {
    return this.sessions.size;
  }

  openSession(
    sessionId: string,
    config: SshHostConfig,
    cols: number,
    rows: number,
    port: SessionPort,
    testOnly = false,
    cwd?: string
  ): void {
    const session = new ShellSession(
      sessionId,
      cols,
      rows,
      config.terminal?.scrollback ?? DEFAULT_SCROLLBACK,
      status => this.deps.reportStatus(sessionId, status),
      cwd
    );
    this.addSession(session, config, port, testOnly);
  }

  /** Open the host's resource monitor, sampling every `intervalSeconds`. */
  openMonitor(
    sessionId: string,
    config: SshHostConfig,
    intervalSeconds: number,
    port: SessionPort
  ): void {
    const session = new MonitorSession(sessionId, intervalSeconds, status =>
      this.deps.reportStatus(sessionId, status)
    );
    this.addSession(session, config, port, false);
  }

  /** Open an SFTP browser on the host. */
  openSftp(sessionId: string, config: SshHostConfig, port: SessionPort): void {
    const session = new SftpSession(
      sessionId,
      () => this.transfers(),
      status => this.deps.reportStatus(sessionId, status)
    );
    this.addSession(session, config, port, false);
  }

  /**
   * Open a headless session for the assistant. It logs in without asking
   * anyone (a question that needs a person fails it, see `ask`) and starts no
   * port forwards. `onOpened` fires once: ready, or why it could not be.
   */
  openAgent(
    sessionId: string,
    config: SshHostConfig,
    onOpened: (outcome: SshAgentOpenOutcome) => void,
    idleMs?: number
  ): void {
    const session = new AgentSession(
      sessionId,
      status => this.deps.reportStatus(sessionId, status),
      onOpened,
      idleMs
    );
    this.addSession(session, config, null, false);
  }

  /** Run one request on an agent session; never rejects. */
  async agentRequest(
    sessionId: string,
    requestId: string,
    request: SshAgentRequest
  ): Promise<SshAgentOutcome> {
    const session = this.sessions.get(sessionId);
    if (!(session instanceof AgentSession)) {
      return { ok: false, code: 'closed', error: 'This SSH session has ended.' };
    }
    return session.request(requestId, request);
  }

  /** Stop a running agent request. */
  abortAgent(requestId: string): void {
    for (const session of this.sessions.values()) {
      if (session instanceof AgentSession) session.abort(requestId);
    }
  }

  /** The host's transfer queue, opening SFTP channels on the live client as it needs them. */
  private transfers(): TransferQueue {
    this.transferQueue ??= new TransferQueue(
      () =>
        new Promise((resolve, reject) => {
          const client = this.client;
          if (!client || this.state !== 'ready') return reject(new Error('Disconnected.'));
          client.sftp((err, sftp) =>
            err ? reject(new Error(channelError('SFTP', err))) : resolve(sftp)
          );
        })
    );
    return this.transferQueue;
  }

  /**
   * Add a session of any kind: it opens its channel as soon as the connection
   * is up, dialling first if nothing else has.
   */
  private addSession(
    session: SessionBase,
    config: SshHostConfig,
    port: SessionPort | null,
    testOnly: boolean
  ): void {
    const sessionId = session.id;
    this.cancelIdle();
    this.sessions.set(sessionId, session);
    if (testOnly) this.testOnly.add(sessionId);
    if (port) void session.attach(port, false);

    if (this.state === 'ready') {
      // A headless dial held the ports back; the first person to open the host gets them.
      if (!session.headless && !testOnly && !this.forwardsStarted && this.client) {
        this.startForwards(this.client, this.config ?? config);
        this.forwardsStarted = true;
      }
      this.openChannel(session);
      return;
    }
    this.waiting.push(session);
    if (this.state === 'connecting') {
      session.setStatus({ state: 'connecting' });
      return;
    }
    // A fresh connection takes the newest settings — an edited host applies on
    // the next dial, never to a connection that is already up.
    this.config = config;
    void this.connect();
  }

  attach(sessionId: string, port: SessionPort): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      port.postMessage({
        t: 'status',
        status: { state: 'closed', reason: 'This session has ended.' }
      });
      port.close();
      return false;
    }
    void session.attach(port, true);
    return true;
  }

  closeSession(sessionId: string): void {
    this.removeSession(sessionId);
  }

  /** Tear everything down now — the app is quitting or the user signed out. */
  shutdown(): void {
    this.cancelIdle();
    this.clearHandshakeTimer();
    for (const id of [...this.sessions.keys()]) {
      const session = this.sessions.get(id);
      session?.setStatus({ state: 'closed', reason: 'Disconnected.' });
      session?.dispose();
    }
    this.sessions.clear();
    this.waiting = [];
    this.state = 'ended';
    this.stopForwards();
    this.endTransfers();
    this.client?.end();
    this.client = null;
    this.endJumpClients();
  }

  // ── Connecting ─────────────────────────────────────────────

  private async connect(): Promise<void> {
    const config = this.config!;
    this.state = 'connecting';
    this.failure = null;
    this.logins = [];
    this.jumpClients = [];
    for (const s of this.waiting) s.setStatus({ state: 'connecting' });
    this.startHandshakeTimer();

    // Through each jump host in turn (outermost first), each a full login of
    // its own — host key and credentials — and the next hop tunnelled over it.
    let sock: Duplex | undefined;
    try {
      const chain = jumpChainOf(config);
      for (let i = 0; i < chain.length; i++) {
        const next = chain[i + 1] ?? config;
        for (const s of this.waiting) s.notice(`Connecting to jump host ${chain[i].name}…\n`);
        // Each hop gets the full handshake budget, not a share of one.
        this.startHandshakeTimer();
        const client = await this.loginThrough(chain[i], sock);
        if (this.state !== 'connecting') return;
        for (const s of this.waiting)
          s.notice(`Connecting to ${next.name} via ${chain[i].name}…\n`);
        sock = await forwardTo(client, next.host, next.port || 22).catch((err: Error) => {
          throw new Error(
            `${chain[i].name} could not reach ${next.host}:${next.port || 22}: ${err.message}`
          );
        });
      }
    } catch (err) {
      if (this.state === 'connecting') this.failAll(this.failure ?? errorMessage(err));
      return;
    }

    let known: SshKnownHost[];
    try {
      known = await this.deps.lookupKnownHosts(config.host, config.port);
    } catch {
      this.failAll('Could not read the trusted host keys on this device.');
      return;
    }
    if (this.state !== 'connecting') return;

    const client = this.deps.createClient();
    this.client = client;
    const login = this.newLogin(config);
    this.startHandshakeTimer();

    client.on('banner', (message: string) => {
      for (const s of this.waiting) s.notice(sanitizeServerText(message));
    });
    client.on('ready', () => {
      if (this.client !== client) return;
      this.clearHandshakeTimer();
      this.state = 'ready';
      // Credentials were needed only to log in; a second session rides the
      // same connection.
      this.logins = [];
      const ready = this.waiting;
      this.waiting = [];
      // A connection test only proves the login: it must not open the host's
      // local ports (a live connection may be holding them).
      const onlyTests = ready.length > 0 && ready.every(s => this.testOnly.has(s.id));
      // Nor must the assistant's headless dial open the user's ports.
      const onlyHeadless = ready.length > 0 && ready.every(s => s.headless);
      for (const s of ready) this.openChannel(s);
      if (!onlyTests && !onlyHeadless) {
        this.startForwards(client, config);
        this.forwardsStarted = true;
      }
      if (this.sessions.size === 0) this.scheduleIdle();
    });
    client.on('error', (err: Error & { level?: string }) => {
      if (this.client !== client) return;
      this.failAll(this.failure ?? describeError(err));
    });
    client.on('close', () => {
      if (this.client !== client) return;
      this.onClientClosed();
    });

    try {
      client.connect(this.connectConfigFor(login, known, sock));
      noDelay(client);
    } catch (err) {
      this.failAll(describeError(err as Error));
    }
  }

  private newLogin(config: SshHostConfig): Login {
    const login: Login = {
      config,
      password: null,
      attempts: { password: 0, keyboard: 0, publickey: 0, agent: 0 },
      keyboardPasswordUsed: false,
      secondFactor: false
    };
    this.logins.push(login);
    return login;
  }

  /**
   * ssh2 options for logging in to `login.config`, over `sock` when it is
   * reached through a jump host. Host-key checks and auth answer through the
   * callback, never a return value — see the class comment.
   */
  private connectConfigFor(login: Login, known: SshKnownHost[], sock?: Duplex): ConnectConfig {
    const config = login.config;
    return {
      host: config.host,
      port: config.port || 22,
      sock: sock as ConnectConfig['sock'],
      username: config.user,
      // The handshake is timed here instead (see startHandshakeTimer): ssh2's
      // readyTimeout also runs while the user reads a fingerprint or types a
      // one-time code, and would cut them off mid-thought.
      readyTimeout: 0,
      keepaliveInterval:
        (config.keepaliveIntervalSec ?? SSH_HOST_DEFAULTS.keepaliveIntervalSec) * 1000,
      keepaliveCountMax: 3,
      algorithms: algorithmsFor(
        known.filter(k => !k.revoked).map(k => k.keyType),
        config.legacyAlgorithms
      ) as ConnectConfig['algorithms'],
      hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
        this.verifyHostKey(login, key, known).then(verify, () => verify(false));
        return undefined;
      },
      authHandler: ((
        methodsLeft: string[] | null,
        partialSuccess: boolean | null,
        next: (auth: AuthAttempt | false) => void
      ) => {
        this.nextAuth(login, methodsLeft, partialSuccess).then(next, () => next(false));
        return undefined;
      }) as AuthHandlerMiddleware
    };
  }

  /** Log in to a jump host (over `sock` when it is itself behind one). Resolves once it is ready. */
  private async loginThrough(hop: SshHostConfig, sock?: Duplex): Promise<Client> {
    const known = await this.deps.lookupKnownHosts(hop.host, hop.port);
    if (this.state !== 'connecting') throw new Error('Cancelled.');
    const client = this.deps.createClient();
    this.jumpClients.push(client);
    const login = this.newLogin(hop);
    return new Promise((resolve, reject) => {
      let settled = false;
      client.on('banner', (message: string) => {
        for (const s of this.waiting) s.notice(sanitizeServerText(message));
      });
      client.once('ready', () => {
        settled = true;
        resolve(client);
      });
      // Kept for the client's whole life: an 'error' with no listener would
      // throw and take the worker down. After login, a dying jump host shows
      // up as the target's socket closing.
      client.on('error', (err: Error & { level?: string }) => {
        if (settled) return;
        settled = true;
        reject(new Error(this.failure ?? `${hop.name}: ${describeError(err)}`));
      });
      client.on('close', () => {
        if (settled) return;
        settled = true;
        reject(new Error(this.failure ?? `The connection to ${hop.name} closed during login.`));
      });
      try {
        client.connect(this.connectConfigFor(login, known, sock));
        noDelay(client);
      } catch (err) {
        settled = true;
        reject(err as Error);
      }
    });
  }

  /**
   * Start the host's forwards:
   * - Local (-L): loopback listener bridged to client.forwardOut
   * - Dynamic (-D): local SOCKS5 proxy server bridged to client.forwardOut
   * - Remote (-R): client.forwardIn on the remote server, bridged to the local target on incoming 'tcp connection'
   */
  private startForwards(client: Client, config: SshHostConfig): void {
    this.stopForwards();
    const generation = this.forwardGeneration;

    const localForwards = config.forwards ?? [];
    const remoteForwards = config.remoteForwards ?? [];
    const dynamicForwards = config.dynamicForwards ?? [];

    if (!localForwards.length && !remoteForwards.length && !dynamicForwards.length) {
      // Sessions may still show the previous connection's forwards.
      for (const s of this.sessions.values()) s.setForwards(this.forwardStates);
      return;
    }

    this.forwardingClient = client;

    this.forwardStates = [
      ...localForwards.map(f => ({ ...f, type: 'local' as const, state: 'listening' as const })),
      ...dynamicForwards.map(f => ({ ...f, type: 'dynamic' as const, state: 'listening' as const }))
    ];

    const publish = () => {
      for (const s of this.sessions.values()) s.setForwards(this.forwardStates);
    };

    // 1. Local port forwards (-L)
    for (const rule of localForwards) {
      const sockets = new Set<Socket>();
      const onConnection = (socket: Socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => socket.destroy());
        client.forwardOut(
          '127.0.0.1',
          socket.remotePort ?? 0,
          rule.remoteHost,
          rule.remotePort,
          (err, channel) => {
            if (err || !channel) {
              socket.destroy();
              return;
            }
            bridgeStreams(socket, channel as unknown as Duplex, () => sockets.delete(socket));
          }
        );
      };
      const server = createServer({ allowHalfOpen: true }, onConnection);
      server.on('error', (err: NodeJS.ErrnoException) => {
        this.forwardStates = this.forwardStates.map(f =>
          f.id === rule.id && f.type === 'local'
            ? {
                ...f,
                state: 'error',
                error:
                  err.code === 'EADDRINUSE'
                    ? `Port ${rule.localPort} is already in use on this computer.`
                    : err.message
              }
            : f
        );
        publish();
      });
      server.listen(rule.localPort, '127.0.0.1');
      this.forwardServers.push({ server, sockets });

      const server6 = createServer({ allowHalfOpen: true }, onConnection);
      server6.on('error', () => server6.close());
      server6.listen({ port: rule.localPort, host: '::1', ipv6Only: true });
      this.forwardServers.push({ server: server6, sockets });
    }

    // 2. Dynamic SOCKS5 port forwards (-D)
    for (const rule of dynamicForwards) {
      const socks = createSocksServer({
        port: rule.localPort,
        onConnect: (socket, target, cb) => {
          client.forwardOut(
            '127.0.0.1',
            socket.remotePort ?? 0,
            target.host,
            target.port,
            (err, channel) => {
              if (err || !channel) {
                cb(err ?? new Error('forwardOut failed'));
                return;
              }
              cb(null, channel as unknown as Duplex);
            }
          );
        },
        onError: (err: NodeJS.ErrnoException) => {
          this.forwardStates = this.forwardStates.map(f =>
            f.id === rule.id && f.type === 'dynamic'
              ? {
                  ...f,
                  state: 'error',
                  error:
                    err.code === 'EADDRINUSE'
                      ? `Port ${rule.localPort} is already in use on this computer.`
                      : err.message
                }
              : f
          );
          publish();
        }
      });
      for (const s of socks.servers) {
        this.forwardServers.push({ server: s, sockets: socks.sockets });
      }
    }

    // 3. Remote port forwards (-R)
    if (remoteForwards.length > 0) {
      this.tcpConnectionListener = (details, accept, reject) => {
        const matchedRule = this.findRemoteForwardRule(details);
        if (!matchedRule) {
          reject?.();
          return;
        }

        const targetHost = matchedRule.targetHost?.trim() || '127.0.0.1';
        const targetPort = matchedRule.targetPort;
        // Defence in depth: a stored or synced rule that points at another machine is only
        // honoured when the user confirmed it (the handler refuses to save it otherwise).
        if (!isLoopbackHost(targetHost) && matchedRule.allowNonLoopbackTarget !== true) {
          reject?.();
          return;
        }
        let settled = false;

        const connectFn = this.deps.connectNet ?? netConnect;
        const localSocket = connectFn({
          host: targetHost,
          port: targetPort,
          allowHalfOpen: true
        });
        localSocket.setTimeout(5_000);

        // Connecting sockets are tracked from creation in remoteSockets
        this.remoteSockets.add(localSocket);

        const fail = () => {
          if (settled) return;
          settled = true;
          this.remoteSockets.delete(localSocket);
          localSocket.destroy();
          reject?.();
        };

        localSocket.once('timeout', fail);
        localSocket.once('error', fail);

        localSocket.once('connect', () => {
          if (settled) return;
          settled = true;
          localSocket.setTimeout(0);
          localSocket.removeListener('timeout', fail);
          localSocket.removeListener('error', fail);

          // Resolved-address check: after connect, require remoteAddress to be loopback
          if (matchedRule.allowNonLoopbackTarget !== true) {
            const addr = localSocket.remoteAddress;
            if (!isLoopbackAddress(addr)) {
              this.remoteSockets.delete(localSocket);
              localSocket.destroy();
              reject?.();
              return;
            }
          }

          let channel: Duplex | undefined;
          try {
            channel = accept?.() as unknown as Duplex;
          } catch {
            this.remoteSockets.delete(localSocket);
            localSocket.destroy();
            reject?.();
            return;
          }

          if (!channel) {
            this.remoteSockets.delete(localSocket);
            localSocket.destroy();
            reject?.();
            return;
          }

          localSocket.once('close', () => this.remoteSockets.delete(localSocket));

          bridgeStreams(localSocket, channel, () => {
            this.remoteSockets.delete(localSocket);
          });
        });
      };

      client.on('tcp connection', this.tcpConnectionListener);

      for (const rule of remoteForwards) {
        const bindAddr = rule.remoteBindAddress?.trim() || '127.0.0.1';
        client.forwardIn(bindAddr, rule.remotePort, (err, boundPort) => {
          // Ignore stale generation; if it succeeded, immediately unforwardIn
          if (this.forwardGeneration !== generation) {
            if (!err) {
              const portToUnforward = boundPort ?? rule.remotePort;
              try {
                client.unforwardIn(bindAddr, portToUnforward, () => {});
              } catch {
                // ignore
              }
            }
            return;
          }

          this.forwardStates = this.forwardStates.filter(f => f.id !== rule.id);
          if (err) {
            this.forwardStates.push({
              ...rule,
              type: 'remote',
              state: 'error',
              error: err.message
            });
            publish();
            return;
          }

          this.forwardStates.push({
            ...rule,
            type: 'remote',
            state: 'listening',
            actualRemotePort: rule.remotePort === 0 ? boundPort : undefined
          });
          publish();
        });
      }
    }

    publish();
  }

  private findRemoteForwardRule(details: {
    destIP: string;
    destPort: number;
  }): SshRemoteForward | undefined {
    const listeningRemoteStates = this.forwardStates.filter(
      (s): s is SshForwardState & { type: 'remote'; state: 'listening' } =>
        s.type === 'remote' && s.state === 'listening'
    );

    const isWildcard = (addr: string) => addr === '0.0.0.0' || addr === '::';

    // Match primarily by destPort === (actualRemotePort ?? remotePort)
    const matchingPortStates = listeningRemoteStates.filter(s => {
      const expectedPort = s.actualRemotePort !== undefined ? s.actualRemotePort : s.remotePort;
      return expectedPort === details.destPort;
    });

    if (matchingPortStates.length === 0) return undefined;

    const destIP = details.destIP?.trim() || '';

    // Several rules can share a port on different bind addresses: an exact bind match wins,
    // then a wildcard bind. A single rule on the port only has to be compatible.
    const bindOf = (s: SshRemoteForward) => s.remoteBindAddress?.trim() || '127.0.0.1';
    const exact = matchingPortStates.find(s => destIP && bindAddressMatches(bindOf(s), destIP));
    if (exact) return exact;
    const wildcard = matchingPortStates.find(s => isWildcard(bindOf(s)));
    if (wildcard) return wildcard;
    // sshd did not report where the connection arrived: the port is the only discriminator.
    if (!destIP && matchingPortStates.length === 1) return matchingPortStates[0];
    return undefined;
  }

  private stopForwards(): void {
    this.forwardGeneration++;
    this.forwardsStarted = false;

    // Both belong to the client that issued the forwards, which is not necessarily this.client
    // any more once a reconnect has replaced it.
    const forwardingClient = this.forwardingClient;
    this.forwardingClient = null;
    if (this.tcpConnectionListener && forwardingClient) {
      try {
        forwardingClient.removeListener('tcp connection', this.tcpConnectionListener);
      } catch {
        // ignore
      }
    }
    this.tcpConnectionListener = null;

    for (const { server, sockets } of this.forwardServers) {
      try {
        server.close();
      } catch {
        // ignore
      }
      for (const socket of sockets) {
        socket.destroy();
      }
    }
    this.forwardServers = [];

    for (const socket of this.remoteSockets) {
      socket.destroy();
    }
    this.remoteSockets.clear();

    const client = forwardingClient;
    if (client) {
      for (const state of this.forwardStates) {
        if (state.type === 'remote' && state.state === 'listening') {
          const bindAddr = state.remoteBindAddress?.trim() || '127.0.0.1';
          const port = state.actualRemotePort ?? state.remotePort;
          try {
            // Throws or reports an error when the connection is already gone: nothing to undo.
            client.unforwardIn(bindAddr, port, () => {});
          } catch {
            // ignore
          }
        }
      }
    }

    this.forwardStates = [];
  }

  /** The connection is gone: transfers in flight fail, and the next connection starts afresh. */
  private endTransfers(): void {
    this.transferQueue?.shutdown('Disconnected.');
    this.transferQueue = null;
  }

  private endJumpClients(): void {
    for (const client of this.jumpClients.reverse()) {
      try {
        client.end();
      } catch {
        // Already gone.
      }
    }
    this.jumpClients = [];
  }

  private async verifyHostKey(login: Login, key: Buffer, known: SshKnownHost[]): Promise<boolean> {
    const config = login.config;
    const verdict = decideHostKey(known, key);
    if (verdict.decision === 'match') {
      this.setWaitingStatus({ state: 'authenticating' });
      return true;
    }

    const info = hostKeyInfo(key);
    if (verdict.decision === 'revoked') {
      this.failure =
        `${config.host} presented a host key that is revoked on this device (${info.fingerprint}). ` +
        'Darang refused to connect.';
      return false;
    }
    if (verdict.decision === 'mismatch') {
      this.failure =
        'The host key has changed. Darang refused to connect: this can mean someone is ' +
        'impersonating the server. Remove the old key under Known Hosts only if you know why it changed.';
      await this.ask({
        kind: 'hostkey-mismatch',
        host: config.host,
        port: config.port,
        key: info,
        expectedFingerprint: verdict.expectedFingerprint
      });
      return false;
    }

    const answer = await this.ask({
      kind: 'hostkey-unknown',
      host: config.host,
      port: config.port,
      key: info,
      knownTypes: verdict.knownTypes
    });
    if (answer?.kind !== 'hostkey' || answer.decision === 'reject') {
      this.failure = 'Host key not trusted.';
      return false;
    }
    if (answer.decision === 'accept-once') this.trustedOnce = true;
    if (answer.decision === 'accept-save') {
      this.deps.saveKnownHost({
        host: config.host,
        port: config.port,
        keyType: info.keyType,
        keyBase64: key.toString('base64'),
        fingerprint: info.fingerprint
      });
    }
    this.setWaitingStatus({ state: 'authenticating' });
    return true;
  }

  /**
   * The next authentication attempt, or false when there is nothing left to
   * try. `partialSuccess` means the server accepted a factor and wants another
   * (a key followed by a one-time code, typically keyboard-interactive).
   */
  private async nextAuth(
    login: Login,
    methodsLeft: string[] | null,
    partialSuccess: boolean | null
  ): Promise<AuthAttempt | false> {
    const config = login.config;
    const username = config.user;
    const allowed = (m: string) => methodsLeft === null || methodsLeft.includes(m);

    if (partialSuccess) login.secondFactor = true;
    if (login.secondFactor) {
      if (allowed('keyboard-interactive') && login.attempts.keyboard < MAX_ATTEMPTS) {
        login.attempts.keyboard++;
        return this.keyboardAttempt(login, false);
      }
      if (allowed('password') && login.attempts.password < MAX_ATTEMPTS) {
        return this.passwordAttempt(login);
      }
      return false;
    }

    switch (config.auth.method) {
      case 'password':
        if (allowed('password')) {
          return login.attempts.password < MAX_ATTEMPTS ? this.passwordAttempt(login) : false;
        }
        // Some servers take the password only through keyboard-interactive.
        // Only then: after three rejected passwords on a server that offers
        // both, more guesses through the other door would be six failures,
        // which is what trips fail2ban and account lockouts.
        if (allowed('keyboard-interactive') && login.attempts.keyboard < MAX_ATTEMPTS) {
          login.attempts.keyboard++;
          return this.keyboardAttempt(login, true);
        }
        return false;

      case 'privateKey': {
        if (login.attempts.publickey++ > 0) return false;
        const key = await this.loadPrivateKey(login);
        if (!key) return false;
        return { type: 'publickey', username, key: key.data, passphrase: key.passphrase };
      }

      case 'agent': {
        if (login.attempts.agent++ > 0) return false;
        const agent =
          this.deps.env.SSH_AUTH_SOCK ||
          (this.deps.env.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : '');
        if (!agent) {
          this.failure = 'No SSH agent is available: SSH_AUTH_SOCK is not set.';
          return false;
        }
        return { type: 'agent', username, agent };
      }

      case 'keyboardInteractive':
        if (allowed('keyboard-interactive') && login.attempts.keyboard < MAX_ATTEMPTS) {
          login.attempts.keyboard++;
          return this.keyboardAttempt(login, false);
        }
        return false;
    }
  }

  private async passwordAttempt(login: Login): Promise<AuthAttempt | false> {
    const retry = login.attempts.password > 0;
    login.attempts.password++;
    const password = await this.getPassword(login, retry);
    if (password === null) return false;
    return { type: 'password', username: login.config.user, password };
  }

  /** The saved password on the first try; asked for on a retry or when none is saved. */
  private async getPassword(login: Login, retry: boolean): Promise<string | null> {
    const config = login.config;
    if (!retry && login.password !== null) return login.password;
    if (!retry && config.auth.savePassword !== false && config.auth.password) {
      login.password = config.auth.password;
      return login.password;
    }
    const answer = await this.ask({
      kind: 'password',
      user: config.user,
      host: config.host,
      port: config.port || 22,
      retry
    });
    if (answer?.kind !== 'secret' || answer.value === null) {
      this.failure = 'Authentication cancelled.';
      return null;
    }
    login.password = answer.value;
    return login.password;
  }

  private keyboardAttempt(login: Login, answerWithPassword: boolean): AuthAttempt {
    const prompt: KeyboardInteractivePrompt = (name, instructions, _lang, prompts, finish) => {
      this.answerKeyboard(login, name, instructions, prompts, answerWithPassword).then(finish, () =>
        finish([])
      );
    };
    return { type: 'keyboard-interactive', username: login.config.user, prompt };
  }

  private async answerKeyboard(
    login: Login,
    name: string,
    instructions: string,
    prompts: Prompt[],
    answerWithPassword: boolean
  ): Promise<string[]> {
    if (prompts.length === 0) return [];
    // A lone hidden prompt asking for the password, on a password host, is
    // answered once without bothering the user; a second one means it was
    // wrong. Anything else (a verification code) goes to the user: sending the
    // password there burns an attempt and puts it where it doesn't belong.
    if (
      answerWithPassword &&
      !login.keyboardPasswordUsed &&
      prompts.length === 1 &&
      !prompts[0].echo &&
      isPasswordPrompt(prompts[0].prompt)
    ) {
      login.keyboardPasswordUsed = true;
      const password = await this.getPassword(login, false);
      if (password === null) {
        this.abort();
        return [];
      }
      return [password];
    }
    const answer = await this.ask({
      kind: 'keyboard-interactive',
      user: login.config.user,
      host: login.config.host,
      name: sanitizeServerText(name),
      instructions: sanitizeServerText(instructions),
      prompts: prompts.map(p => ({ prompt: sanitizeServerText(p.prompt), echo: !!p.echo }))
    });
    if (answer?.kind !== 'keyboard-interactive' || answer.answers === null) {
      this.failure = 'Authentication cancelled.';
      this.abort();
      return [];
    }
    return answer.answers;
  }

  /** The key to offer, decrypted with a saved or asked-for passphrase; null when unusable. */
  private async loadPrivateKey(
    login: Login
  ): Promise<{ data: Buffer | string; passphrase?: string } | null> {
    const auth = login.config.auth;
    let data: Buffer | string;
    let label: string;
    if (auth.privateKey?.trim()) {
      data = auth.privateKey;
      label = 'the key stored in Darang';
    } else if (auth.privateKeyPath?.trim()) {
      const path = resolveKeyPath(auth.privateKeyPath);
      label = auth.privateKeyPath;
      try {
        data = await this.deps.readFile(path);
        const warning = await this.deps.keyFileWarning?.(path);
        if (warning) for (const s of this.waiting) s.notice(`${warning}\n`);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        this.failure =
          code === 'ENOENT'
            ? `Key file not found on this device: ${auth.privateKeyPath}`
            : `Could not read the key file ${auth.privateKeyPath}: ${errorMessage(err)}`;
        return null;
      }
    } else {
      this.failure = 'No private key is configured for this host.';
      return null;
    }

    let passphrase = auth.passphrase || undefined;
    for (let tries = 0; ; tries++) {
      const parsed = utils.parseKey(data, passphrase);
      if (!(parsed instanceof Error)) return { data, passphrase };
      const needsPassphrase = /passphrase|decrypt|integrity/i.test(parsed.message);
      if (!needsPassphrase || tries >= MAX_ATTEMPTS) {
        this.failure = needsPassphrase
          ? 'Wrong passphrase for the private key.'
          : `Could not read the private key: ${parsed.message}`;
        return null;
      }
      const answer = await this.ask({
        kind: 'passphrase',
        keyLabel: label,
        retry: tries > 0 || !!auth.passphrase
      });
      if (answer?.kind !== 'secret' || answer.value === null) {
        this.failure = 'Authentication cancelled.';
        return null;
      }
      passphrase = answer.value;
    }
  }

  // ── Sessions ───────────────────────────────────────────────

  private openChannel(session: SessionBase): void {
    const client = this.client;
    if (!client || !this.sessions.has(session.id)) return;
    session.serverVersion = readServerVersion(client);

    if (this.testOnly.has(session.id)) {
      session.setStatus({ state: 'ready' });
      // Closed explicitly, so main forgets the session and stops this worker.
      session.setStatus({ state: 'closed', reason: 'Connection test complete.' });
      this.removeSession(session.id);
      return;
    }

    session.open(client, this.config!, {
      isOpen: () => this.sessions.has(session.id),
      remove: () => this.removeSession(session.id),
      forwards: this.forwardStates
    });
  }

  private removeSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const wasTest = this.testOnly.delete(sessionId);
    this.sessions.delete(sessionId);
    this.waiting = this.waiting.filter(s => s !== session);
    session.dispose();
    if (this.sessions.size > 0) return;

    // A test connection is never reused, so there is nothing to linger for.
    if (this.state === 'ready' && wasTest) this.client?.end();
    else if (this.state === 'ready') this.scheduleIdle();
    else if (this.state === 'connecting') this.abort();
    else this.deps.onIdle();
  }

  private onClientClosed(): void {
    const wasConnecting = this.state === 'connecting';
    this.clearHandshakeTimer();
    this.cancelIdle();
    this.state = 'ended';
    this.client = null;
    this.stopForwards();
    this.endTransfers();
    this.endJumpClients();
    this.logins = [];
    this.trustedOnce = false;
    const reason = this.failure;
    for (const session of this.sessions.values()) {
      if (session.status.state === 'closed' || session.status.state === 'error') continue;
      session.setStatus(
        wasConnecting
          ? { state: 'error', message: reason ?? 'The connection closed during login.' }
          : { state: 'closed', reason: reason ?? 'Connection closed.' }
      );
    }
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
    this.waiting = [];
    this.state = 'idle';
    this.deps.onIdle();
  }

  private failAll(message: string): void {
    this.failure = message;
    for (const session of this.sessions.values()) {
      if (session.status.state === 'closed' || session.status.state === 'error') continue;
      session.setStatus({ state: 'error', message });
    }
    if (this.client) {
      this.client.destroy();
      // ssh2 follows with 'close', which finishes the teardown.
    } else {
      this.onClientClosed();
    }
  }

  /** Drop a connection that is still logging in (a cancelled prompt, no sessions left). */
  private abort(): void {
    this.failure ??= 'Authentication cancelled.';
    this.client?.end();
    if (!this.client) this.onClientClosed();
  }

  private setWaitingStatus(status: SshSessionStatus): void {
    for (const s of this.waiting) s.setStatus(status);
  }

  // ── Prompts & timers ───────────────────────────────────────

  /**
   * Ask through the first session still waiting on the connection. The
   * handshake timer stops while the user is being asked: the server's own
   * login grace period is the limit then.
   */
  private async ask(prompt: SshPrompt): Promise<SshPromptAnswer | null> {
    this.openPrompts++;
    this.clearHandshakeTimer();
    try {
      // If the tab being asked closes, the question moves to the next session
      // still waiting — closing one tab must not cancel another's login.
      for (;;) {
        // A headless session has nobody to ask. With no person waiting, it is told why it fails.
        const lead = this.waiting.find(s => !s.headless);
        if (!lead) {
          for (const s of this.waiting) s.refuse(prompt);
          return null;
        }
        const answer = await lead.ask(prompt);
        if (answer !== null || this.sessions.has(lead.id)) return answer;
      }
    } finally {
      this.openPrompts--;
      if (this.openPrompts === 0 && this.state === 'connecting') this.startHandshakeTimer();
    }
  }

  private startHandshakeTimer(): void {
    this.clearHandshakeTimer();
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.state !== 'connecting' || this.openPrompts > 0) return;
      this.failAll(`Timed out connecting to ${this.config!.host}.`);
    }, HANDSHAKE_TIMEOUT_MS);
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private scheduleIdle(): void {
    this.cancelIdle();
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null;
        if (this.sessions.size > 0) return;
        if (this.client) this.client.end();
        else this.deps.onIdle();
      },
      this.trustedOnce ? 0 : IDLE_GRACE_MS
    );
  }

  private cancelIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

/** ssh2 / socket errors in words a user can act on. */
export function describeError(err: Error & { level?: string; code?: string }): string {
  switch (err.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'Host not found.';
    case 'ECONNREFUSED':
      return 'Connection refused: nothing is listening on that port.';
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'The host could not be reached.';
    case 'ECONNRESET':
      return 'The connection was reset by the server.';
  }
  if (err.level === 'client-authentication') return 'Authentication failed.';
  return err.message || 'Connection failed.';
}
