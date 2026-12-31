import type { Duplex } from 'stream';
import { connect as netConnect, createServer, type Server, type Socket } from 'net';
import type { Client, TcpConnectionDetails } from 'ssh2';
import type {
  SshDynamicForward,
  SshForwardState,
  SshHostConfig,
  SshPortForward,
  SshRemoteForward
} from '@ext/ssh/shared/types';
import { isLoopbackHost } from '@shared/utils/localConnection';
import { bindAddressMatches, isLoopbackAddress } from '../shared/loopback';
import { bridgeStreams, createSocksServer } from './socksServer';

type Forward =
  | { type: 'local'; rule: SshPortForward }
  | { type: 'dynamic'; rule: SshDynamicForward }
  | { type: 'remote'; rule: SshRemoteForward };

/** A forward of the host that was started on the current connection. */
interface RunningForward {
  /** Its type and all its settings: a forward whose settings change is another one. */
  key: string;
  /** The rule of a remote forward, which the server has to undo. */
  remoteRule?: SshRemoteForward;
  /** Unset while the server has not answered a remote forward. */
  state?: SshForwardState;
  sockets: Set<Socket>;
  servers: Server[];
  isStopped: boolean;
}

export type ForwardSettings = Pick<
  SshHostConfig,
  'forwards' | 'dynamicForwards' | 'remoteForwards'
>;

const forwardsOf = (settings: ForwardSettings): Forward[] => [
  ...(settings.forwards ?? []).map(rule => ({ type: 'local' as const, rule })),
  ...(settings.dynamicForwards ?? []).map(rule => ({ type: 'dynamic' as const, rule })),
  ...(settings.remoteForwards ?? []).map(rule => ({ type: 'remote' as const, rule }))
];

const keyOf = ({ type, rule }: Forward) =>
  JSON.stringify([
    type,
    Object.fromEntries(Object.entries(rule).sort(([a], [b]) => (a < b ? -1 : 1)))
  ]);

const bindAddressOf = (rule: SshRemoteForward) => rule.remoteBindAddress?.trim() || '127.0.0.1';
const isWildcard = (address: string) => address === '0.0.0.0' || address === '::';

const listenError = (err: NodeJS.ErrnoException, port: number) =>
  err.code === 'EADDRINUSE' ? `Port ${port} is already in use on this computer.` : err.message;

/**
 * The port forwards of a host, on its one connection:
 * - local (-L): a loopback listener, bridged to `client.forwardOut`
 * - dynamic (-D): a local SOCKS5 proxy, bridged to `client.forwardOut`
 * - remote (-R): `client.forwardIn` on the server, bridged to the local target on each 'tcp connection'
 */
export class HostForwards {
  private running: RunningForward[] = [];
  private client: Client | null = null;

  constructor(
    private readonly deps: {
      publish(states: SshForwardState[]): void;
      connectNet?: typeof netConnect;
    }
  ) {}

  get states(): SshForwardState[] {
    return this.running.flatMap(({ state }) => (state ? [state] : []));
  }

  /**
   * Runs exactly the forwards of these settings. One that runs already is left alone, with the connections through it; one
   * that could not start is tried again.
   */
  apply(client: Client, settings: ForwardSettings): void {
    if (this.client !== client) this.stop();
    if (!this.client) {
      this.client = client;
      client.on('tcp connection', this.onRemoteConnection);
    }
    const wanted = forwardsOf(settings);
    const wantedKeys = new Set(wanted.map(keyOf));
    const isKept = (forward: RunningForward) =>
      wantedKeys.has(forward.key) && forward.state?.state !== 'error';
    for (const forward of this.running) if (!isKept(forward)) this.stopOne(client, forward);
    const kept = new Map(this.running.filter(isKept).map(forward => [forward.key, forward]));

    // Listed before any is started, since a start may report back at once.
    const added: Array<() => void> = [];
    this.running = wanted.map(forward => {
      const key = keyOf(forward);
      const same = kept.get(key);
      if (same) return same;
      const fresh: RunningForward = { key, sockets: new Set(), servers: [], isStopped: false };
      added.push(() => this.start(client, forward, fresh));
      return fresh;
    });
    for (const start of added) start();
    this.publish();
  }

  /** Ends every forward. The client may be gone already. */
  stop(): void {
    const { client } = this;
    if (!client) return;
    client.removeListener('tcp connection', this.onRemoteConnection);
    for (const forward of this.running) this.stopOne(client, forward);
    this.running = [];
    this.client = null;
  }

  private publish(): void {
    this.deps.publish(this.states);
  }

  private start(client: Client, forward: Forward, running: RunningForward): void {
    if (forward.type === 'local') this.startLocal(client, forward.rule, running);
    else if (forward.type === 'dynamic') this.startDynamic(client, forward.rule, running);
    else this.startRemote(client, forward.rule, running);
  }

  private stopOne(client: Client, forward: RunningForward): void {
    forward.isStopped = true;
    for (const server of forward.servers) server.close();
    for (const socket of forward.sockets) socket.destroy();
    forward.sockets.clear();
    const { remoteRule, state } = forward;
    if (!remoteRule || state?.state === 'error') return;
    const port = state?.type === 'remote' ? state.actualRemotePort : undefined;
    // The server takes requests in order: undone now, even unanswered, the port is free for the forward that comes next.
    // Only a port the server still has to choose must wait for its answer.
    if (port || remoteRule.remotePort) unforward(client, remoteRule, port ?? remoteRule.remotePort);
  }

  private fail(running: RunningForward, state: SshForwardState): void {
    if (running.isStopped) return;
    running.state = state;
    // The other address family may listen: a forward that is shown as failed must not answer there.
    for (const server of running.servers) server.close();
    this.publish();
  }

  private startLocal(client: Client, rule: SshPortForward, running: RunningForward): void {
    const { sockets } = running;
    running.state = { ...rule, type: 'local', state: 'listening' };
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
          bridgeStreams(socket, channel, () => sockets.delete(socket));
        }
      );
    };
    const server = createServer({ allowHalfOpen: true }, onConnection);
    server.on('error', (err: NodeJS.ErrnoException) => {
      this.fail(running, {
        ...rule,
        type: 'local',
        state: 'error',
        error: listenError(err, rule.localPort)
      });
    });
    server.listen(rule.localPort, '127.0.0.1');

    const server6 = createServer({ allowHalfOpen: true }, onConnection);
    server6.on('error', () => server6.close());
    server6.listen({ port: rule.localPort, host: '::1', ipv6Only: true });
    running.servers = [server, server6];
  }

  private startDynamic(client: Client, rule: SshDynamicForward, running: RunningForward): void {
    running.state = { ...rule, type: 'dynamic', state: 'listening' };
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
            cb(null, channel);
          }
        );
      },
      onError: (err: NodeJS.ErrnoException) => {
        this.fail(running, {
          ...rule,
          type: 'dynamic',
          state: 'error',
          error: listenError(err, rule.localPort)
        });
      }
    });
    running.servers = socks.servers;
    running.sockets = socks.sockets;
  }

  private startRemote(client: Client, rule: SshRemoteForward, running: RunningForward): void {
    running.remoteRule = rule;
    client.forwardIn(bindAddressOf(rule), rule.remotePort, (err, boundPort) => {
      if (running.isStopped) {
        if (!err && rule.remotePort === 0 && boundPort) unforward(client, rule, boundPort);
        return;
      }
      running.state = err
        ? { ...rule, type: 'remote', state: 'error', error: err.message }
        : {
            ...rule,
            type: 'remote',
            state: 'listening',
            actualRemotePort: rule.remotePort === 0 ? boundPort : undefined
          };
      this.publish();
    });
  }

  private readonly onRemoteConnection = (
    details: TcpConnectionDetails,
    accept: () => Duplex,
    reject: () => void
  ): void => {
    const matched = this.findRemote(details);
    if (!matched) {
      reject?.();
      return;
    }
    const { rule, sockets } = matched;
    const targetHost = rule.targetHost?.trim() || '127.0.0.1';
    // Defence in depth: a stored or synced rule that points at another machine is only
    // honoured when the user confirmed it (the handler refuses to save it otherwise).
    if (!isLoopbackHost(targetHost) && rule.allowNonLoopbackTarget !== true) {
      reject?.();
      return;
    }

    const localSocket = (this.deps.connectNet ?? netConnect)({
      host: targetHost,
      port: rule.targetPort,
      allowHalfOpen: true
    });
    localSocket.setTimeout(5_000);
    // Tracked from its creation, so that a stop ends it while it still connects.
    sockets.add(localSocket);

    const refuse = () => {
      sockets.delete(localSocket);
      localSocket.destroy();
      reject?.();
    };
    let isSettled = false;
    const fail = () => {
      if (isSettled) return;
      isSettled = true;
      refuse();
    };
    localSocket.once('timeout', fail);
    localSocket.once('error', fail);
    // Stopping the forward destroys the socket, and the server must hear that nobody will answer.
    localSocket.once('close', fail);

    localSocket.once('connect', () => {
      if (isSettled) return;
      isSettled = true;
      localSocket.setTimeout(0);
      localSocket.removeListener('timeout', fail);
      localSocket.removeListener('error', fail);
      localSocket.removeListener('close', fail);

      // The name may have resolved to another machine.
      if (rule.allowNonLoopbackTarget !== true && !isLoopbackAddress(localSocket.remoteAddress)) {
        refuse();
        return;
      }
      let channel: Duplex | undefined;
      try {
        channel = accept?.();
      } catch {
        channel = undefined;
      }
      if (!channel) {
        refuse();
        return;
      }
      localSocket.once('close', () => sockets.delete(localSocket));
      bridgeStreams(localSocket, channel, () => sockets.delete(localSocket));
    });
  };

  /**
   * Several rules can share a port on different bind addresses: an exact bind match wins, then a wildcard bind. A single
   * rule on the port only has to be compatible.
   */
  private findRemote({
    destIP,
    destPort
  }: Pick<TcpConnectionDetails, 'destIP' | 'destPort'>):
    { rule: SshRemoteForward; sockets: Set<Socket> } | undefined {
    const onPort = this.running.flatMap(({ state, sockets }) =>
      state?.type === 'remote' &&
      state.state === 'listening' &&
      (state.actualRemotePort ?? state.remotePort) === destPort
        ? [{ rule: state, sockets }]
        : []
    );
    const address = destIP?.trim() || '';
    const matched =
      onPort.find(({ rule }) => address && bindAddressMatches(bindAddressOf(rule), address)) ??
      onPort.find(({ rule }) => isWildcard(bindAddressOf(rule)));
    if (matched) return matched;
    // sshd did not report where the connection arrived: the port is the only discriminator.
    return !address && onPort.length === 1 ? onPort[0] : undefined;
  }
}

function unforward(client: Client, rule: SshRemoteForward, port: number): void {
  try {
    client.unforwardIn(bindAddressOf(rule), port, () => {});
  } catch {
    // Throws when the connection is already gone: nothing to undo.
  }
}
