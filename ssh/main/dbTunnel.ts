import { createServer, type Server, type Socket } from 'net';
import { pipeline, type Duplex } from 'stream';
import { Client, utils } from 'ssh2';
import type {
  AuthHandlerMiddleware,
  ConnectConfig,
  KeyboardInteractiveCallback,
  Prompt
} from 'ssh2';
import type { SshHostConfig, SshKnownHost } from '@ext/ssh/shared/types';
import { algorithmsFor, decideHostKey, knownHostsKey } from './hostKeys';
import { noDelay } from './noDelay';
import { readKeyFile, resolveKeyPath } from '@host/main/keyPath';
import { isPasswordPrompt } from '../shared/sanitize';
import { privateEndpoint } from '@host/main/privateEndpoint';
import { errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/main/log';

const log = rootLog.child('db-tunnel');

/**
 * A database connection reaching its server through saved SSH hosts
 *. Runs inside the DB worker.
 *
 * Unlike a terminal, a database connect has nobody to ask: no host-key prompt,
 * no password dialog. So the tunnel only goes where the answers already exist
 * — host keys this device trusts, credentials that are saved — and says
 * plainly what is missing otherwise.
 */
export interface DbTunnelSpec {
  /** SSH hosts to pass through, outermost first; the last one reaches the database. */
  chain: SshHostConfig[];
  /** Trusted keys per hop, keyed `host:port` (host lower-cased). */
  known: Record<string, SshKnownHost[]>;
  /** The database server, as seen from the last SSH host. */
  target: { host: string; port: number };
}

export interface DbTunnel {
  /**
   * Where the adapter connects: a Unix socket in a directory only this user
   * can enter, or a randomly named Windows pipe. Never a TCP port — any local
   * process, and any other user, could use one of those.
   */
  socketPath: string;
  /** True once the tunnel is shut: closed on purpose, or because an SSH hop dropped. */
  readonly closed: boolean;
  close(): void;
}

export interface DbTunnelDeps {
  createClient(): Client;
  readKeyFile(path: string): Promise<Buffer>;
  env: { SSH_AUTH_SOCK?: string; platform: NodeJS.Platform };
}

const defaultDeps: DbTunnelDeps = {
  createClient: () => new Client(),
  readKeyFile,
  env: { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, platform: process.platform }
};

/** Probe often: a tunnel that died quietly behind a NAT would otherwise hang the pool. */
const KEEPALIVE_MS = 15_000;
const READY_TIMEOUT_MS = 20_000;

function tunnelError(message: string): Error {
  return Object.assign(new Error(message), { code: 'SSH_TUNNEL' });
}

type Attempt =
  | { type: 'password'; username: string; password: string }
  | { type: 'publickey'; username: string; key: Buffer | string; passphrase?: string }
  | { type: 'agent'; username: string; agent: string }
  | {
      type: 'keyboard-interactive';
      username: string;
      prompt: (
        name: string,
        instructions: string,
        lang: string,
        prompts: Prompt[],
        finish: KeyboardInteractiveCallback
      ) => void;
    };

/** The login attempts a hop can make without asking anyone — or why it can't. */
export async function attemptsFor(hop: SshHostConfig, deps: DbTunnelDeps): Promise<Attempt[]> {
  const username = hop.user;
  const auth = hop.auth;
  const savedPassword = auth.savePassword !== false && auth.password ? auth.password : null;
  // A lone hidden prompt asking for the password gets it; anything else (a
  // one-time code) would need a person, and never gets the password.
  const keyboardWithPassword = (password: string): Attempt => ({
    type: 'keyboard-interactive',
    username,
    prompt: (_n, _i, _l, prompts, finish) =>
      finish(
        prompts.length === 1 && !prompts[0].echo && isPasswordPrompt(prompts[0].prompt)
          ? [password]
          : []
      )
  });

  switch (auth.method) {
    case 'password':
    case 'keyboardInteractive':
      if (!savedPassword) {
        throw tunnelError(
          `${hop.name} asks for its password each time, so it can't carry a database ` +
            'connection. Save its password to use it as a tunnel.'
        );
      }
      return auth.method === 'password'
        ? [
            { type: 'password', username, password: savedPassword },
            keyboardWithPassword(savedPassword)
          ]
        : [keyboardWithPassword(savedPassword)];

    case 'privateKey': {
      let data: Buffer | string;
      if (auth.privateKey?.trim()) data = auth.privateKey;
      else if (auth.privateKeyPath?.trim()) {
        try {
          data = await deps.readKeyFile(resolveKeyPath(auth.privateKeyPath));
        } catch (err) {
          throw tunnelError(
            (err as NodeJS.ErrnoException).code === 'ENOENT'
              ? `${hop.name}'s key file is not on this device: ${auth.privateKeyPath}`
              : `Could not read ${hop.name}'s key file: ${errorMessage(err)}`
          );
        }
      } else throw tunnelError(`${hop.name} has no private key configured.`);
      const parsed = utils.parseKey(data, auth.passphrase || undefined);
      if (parsed instanceof Error) {
        throw tunnelError(
          /passphrase|decrypt|integrity/i.test(parsed.message)
            ? `${hop.name}'s key needs its passphrase saved to carry a database connection.`
            : `Could not read ${hop.name}'s private key: ${parsed.message}`
        );
      }
      return [{ type: 'publickey', username, key: data, passphrase: auth.passphrase || undefined }];
    }

    case 'agent': {
      const agent =
        deps.env.SSH_AUTH_SOCK ||
        (deps.env.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : '');
      if (!agent) throw tunnelError('No SSH agent is available: SSH_AUTH_SOCK is not set.');
      return [{ type: 'agent', username, agent }];
    }
  }
}

function forwardTo(client: Client, host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (err, stream) =>
      err ? reject(err) : resolve(stream as unknown as Duplex)
    );
  });
}

/** Log in to one hop, non-interactively. Resolves once it is ready. */
async function loginHop(
  client: Client,
  hop: SshHostConfig,
  known: SshKnownHost[],
  sock: Duplex | undefined,
  deps: DbTunnelDeps
): Promise<void> {
  const attempts = await attemptsFor(hop, deps);
  let failure: string | null = null;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      reject(tunnelError(failure ?? message));
    };
    client.once('ready', () => {
      settled = true;
      resolve();
    });
    // Kept for the client's life: an unhandled 'error' would kill the worker.
    client.on('error', err => fail(`${hop.name}: ${err.message}`));
    client.on('close', () => fail(`The connection to ${hop.name} closed during login.`));

    const config: ConnectConfig = {
      host: hop.host,
      port: hop.port || 22,
      sock: sock as ConnectConfig['sock'],
      username: hop.user,
      readyTimeout: READY_TIMEOUT_MS,
      keepaliveInterval: KEEPALIVE_MS,
      keepaliveCountMax: 3,
      algorithms: algorithmsFor(
        known.filter(k => !k.revoked).map(k => k.keyType),
        hop.legacyAlgorithms
      ) as ConnectConfig['algorithms'],
      // Synchronous answer through the callback — never a returned Promise,
      // which ssh2 would read as "accept any key". Only an already-trusted key
      // passes: there is nobody here to ask about a new one.
      hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => {
        const verdict = decideHostKey(known, key);
        if (verdict.decision !== 'match') {
          failure =
            verdict.decision === 'revoked'
              ? `${hop.name} presented a revoked host key, so the database connection was refused.`
              : verdict.decision === 'mismatch'
                ? `${hop.name}'s host key has changed, so the database connection was refused. ` +
                  'Check it in a terminal to that host.'
                : `${hop.name}'s host key isn't trusted on this device yet. Open a terminal to ` +
                  `${hop.name} once to check and trust it, then connect again.`;
        }
        verify(verdict.decision === 'match');
        return undefined;
      },
      authHandler: ((
        _methodsLeft: string[] | null,
        _partial: boolean | null,
        next: (auth: Attempt | false) => void
      ) => {
        const attempt = attempts.shift();
        if (!attempt) failure ??= `${hop.name} did not accept the saved credentials.`;
        next(attempt ?? false);
        return undefined;
      }) as AuthHandlerMiddleware
    };
    try {
      client.connect(config);
      noDelay(client);
    } catch (err) {
      fail(errorMessage(err));
    }
  });
}

/**
 * Open the SSH chain and a local listener whose every connection is carried to
 * the database — one channel per connection, so connection pools just work.
 */
export async function openDbTunnel(
  spec: DbTunnelSpec,
  deps: DbTunnelDeps = defaultDeps
): Promise<DbTunnel> {
  if (spec.chain.length === 0) throw tunnelError('No SSH host to tunnel through.');
  const clients: Client[] = [];
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let endpoint: { path: string; cleanup: () => void } | null = null;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    server?.close();
    for (const s of sockets) s.destroy();
    try {
      endpoint?.cleanup();
    } catch {
      // Best effort: the OS clears its temp directory eventually.
    }
    for (const c of [...clients].reverse()) {
      try {
        c.end();
      } catch {
        // Already gone.
      }
    }
  };

  try {
    let sock: Duplex | undefined;
    for (let i = 0; i < spec.chain.length; i++) {
      const hop = spec.chain[i];
      const client = deps.createClient();
      clients.push(client);
      await loginHop(
        client,
        hop,
        spec.known[knownHostsKey(hop.host, hop.port || 22)] ?? [],
        sock,
        deps
      );
      // Once up, losing any hop means the database is unreachable: drop the
      // local side at once so the pool fails fast instead of hanging.
      client.on('close', close);
      const next = spec.chain[i + 1];
      if (next) {
        sock = await forwardTo(client, next.host, next.port || 22).catch((err: Error) => {
          throw tunnelError(
            `${hop.name} could not reach ${next.host}:${next.port || 22}: ${err.message}`
          );
        });
      }
    }

    const last = clients[clients.length - 1];
    const lastHop = spec.chain[spec.chain.length - 1];
    server = createServer(socket => {
      if (closed) {
        socket.destroy();
        return;
      }
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => socket.destroy());
      last.forwardOut(
        '127.0.0.1',
        socket.remotePort ?? 0,
        spec.target.host,
        spec.target.port,
        (err, channel) => {
          // The tunnel may have closed while this channel was opening.
          if (closed) {
            (channel as unknown as Duplex | undefined)?.destroy();
            socket.destroy();
            return;
          }
          if (err) {
            log.warn('a hop could not open a channel to the database', {
              hop: lastHop.name,
              reason: err.message
            });
            socket.destroy();
            return;
          }
          pipeline(socket, channel as unknown as Duplex, socket, () => socket.destroy());
        }
      );
    });
    const listening = server;
    endpoint = privateEndpoint();
    const socketPath = endpoint.path;
    await new Promise<void>((resolve, reject) => {
      listening.once('error', reject);
      listening.listen(socketPath, () => resolve());
    });
    return {
      socketPath,
      get closed() {
        return closed;
      },
      close
    };
  } catch (err) {
    close();
    throw err;
  }
}

/**
 * Why a tunnel through `chain` (outermost first) couldn't open on its own, or
 * null when it can: every hop's key trusted (and not revoked), every hop's
 * login usable without asking — the same checks `openDbTunnel` makes, short of
 * dialling. For the connection dialog, before the user saves.
 */
export async function tunnelProblem(
  chain: SshHostConfig[],
  known: Record<string, SshKnownHost[]>,
  deps: DbTunnelDeps = defaultDeps
): Promise<string | null> {
  for (const hop of chain) {
    const entries = known[knownHostsKey(hop.host, hop.port || 22)] ?? [];
    const revoked = new Set(entries.filter(k => k.revoked).map(k => k.keyBase64));
    const trusted = entries.filter(k => !k.revoked && !revoked.has(k.keyBase64));
    if (trusted.length === 0) {
      return `${hop.name}'s host key isn't trusted on this device yet. Open a terminal to it once, or test it, to check and trust it.`;
    }
    try {
      await attemptsFor(hop, deps);
    } catch (err) {
      return errorMessage(err);
    }
  }
  return null;
}
