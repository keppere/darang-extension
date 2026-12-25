import http from 'node:http';
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { Closable } from './proxy';
import type { Tunnel } from './tunnels';

/** One request at a time, so that the next one gets the connection of the one before. */
const ONE_CONNECTION = { keepAlive: true, maxSockets: 1, maxFreeSockets: 1 };

/** For a connection that was opened already, through a proxy. */
class OpenedAgent extends http.Agent {
  constructor(private readonly socket: TLSSocket) {
    super(ONE_CONNECTION);
  }

  get isOpen(): boolean {
    return this.socket.writable;
  }

  override createConnection(): TLSSocket {
    return this.socket;
  }
}

/**
 * The way to one server, kept open from one request to the next: NTLM signs in the connection it is on. A server that
 * closes it gets the next request on a new one, and refuses that.
 */
export class KeptConnection {
  private readonly plain = new http.Agent(ONE_CONNECTION);
  private readonly secure = new https.Agent(ONE_CONNECTION);
  private readonly held = new Set<Closable>();
  private tunnel?: Tunnel;
  private opened?: OpenedAgent;

  agentFor({ protocol }: URL): http.Agent {
    return protocol === 'https:' ? this.secure : this.plain;
  }

  async tunnelOf(open: () => Promise<Tunnel>): Promise<Tunnel> {
    return (this.tunnel ??= await open());
  }

  /** `open` gives what it opens to `hold`, also when it fails later. */
  async openedAgent(open: () => Promise<TLSSocket>): Promise<http.Agent> {
    if (!this.opened?.isOpen) this.opened = new OpenedAgent(await open());
    return this.opened;
  }

  hold(closable: Closable): void {
    this.held.add(closable);
  }

  holds(closable: Closable): boolean {
    return this.held.has(closable);
  }

  close(): void {
    for (const agent of [this.plain, this.secure, this.opened]) agent?.destroy();
    for (const closable of this.held) closable.destroy();
    this.tunnel?.hangUp();
  }
}
