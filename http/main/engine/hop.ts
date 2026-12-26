import http from 'node:http';
import type { Socket } from 'node:net';
import { pipeline, Readable, type Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import type { OutgoingHeader } from '@ext/http/shared/headers';
import type { MarkedText } from '@ext/http/shared/markedText';
import type { HttpTimings, HttpTlsInfo } from '@ext/http/shared/send.types';
import { connectionErrorText, ExplainedError, routedErrorText } from './connectionErrors';
import type { KeptConnection } from './keptConnection';
import type { SendNetwork } from './network';
import {
  connectThrough,
  dialledHost,
  identityOptions,
  proxyError,
  proxyRequestOptions,
  requesterFor,
  type Closable
} from './proxy';
import type { OpenedBody } from './requestBody';
import type { Tunnel } from './tunnels';

/** Enough for any real server; Node's own limit of 16 KB is not. */
const MAX_HEADER_BYTES = 256 * 1024;

export interface HopOptions {
  method: string;
  url: MarkedText;
  /** Everything to send, `Host` and `Content-Length` included. */
  headers: readonly OutgoingHeader[];
  body?: OpenedBody;
  timeoutMs?: number;
  network: SendNetwork;
  usesClientCertificate: boolean;
  /** Instead of a connection of its own. Whoever made it closes it. */
  kept?: KeptConnection;
  signal: AbortSignal;
  /** Asks the server to take the connection over for a WebSocket. */
  upgrades?: boolean;
  /** Told the name of the saved host or cluster once the way through it is open. */
  onRoute?(name: string): void;
}

export interface ReplyHead {
  status: number;
  statusText: string;
  httpVersion: string;
  /** As received: name, value, name, value. */
  rawHeaders: readonly string[];
  headers: http.IncomingHttpHeaders;
  tls?: HttpTlsInfo;
}

export interface HopResult<T> {
  head: ReplyHead;
  timings: HttpTimings;
  value: T;
}

/** A request that got no reply. `timings` tell how far it came. */
export class HopError extends Error {
  constructor(
    message: string,
    readonly timings: HttpTimings
  ) {
    super(message);
  }
}

/** Why a hop was stopped from here, also while the body was arriving. */
export class TimeoutError extends ExplainedError {}

function tlsInfoOf(socket: Duplex): HttpTlsInfo | undefined {
  if (!('getPeerCertificate' in socket)) return undefined;
  const tls = socket as TLSSocket;
  const { subject, issuer, valid_to } = tls.getPeerCertificate();
  // A name can be repeated, and is then a list.
  const nameOf = (entity: typeof subject | undefined): string =>
    [entity?.CN ?? entity?.O ?? ''].flat().join(', ');
  return {
    protocol: tls.getProtocol() ?? '',
    cipher: tls.getCipher()?.name ?? '',
    subject: nameOf(subject),
    issuer: nameOf(issuer),
    validTo: valid_to ?? '',
    // Set when it was not checked, or would not have passed.
    problem: tls.authorized ? undefined : String(tls.authorizationError ?? 'not trusted')
  };
}

/** When each step of a request ended, in the order they happen. */
class Clock {
  private readonly startedAt = performance.now();
  private readonly marks: Partial<
    Record<'dns' | 'connect' | 'tls' | 'sent' | 'head' | 'end', number>
  > = {};

  mark(step: keyof Clock['marks'], at = performance.now()): void {
    this.marks[step] ??= at;
  }

  timings(): HttpTimings {
    const { dns, connect, tls, sent, head, end } = this.marks;
    const between = (to: number | undefined, from: number | undefined): number | undefined =>
      to === undefined ? undefined : Math.max(0, to - (from ?? this.startedAt));
    return {
      dns: between(dns, undefined),
      connect: between(connect, dns),
      tls: between(tls, connect),
      // A reply can come before the whole body was sent.
      waiting: between(head, sent && head && sent <= head ? sent : (tls ?? connect ?? dns)),
      download: head === undefined ? undefined : between(end, head),
      total: (end ?? performance.now()) - this.startedAt
    };
  }
}

/** One header per name: a repeated one becomes a list, which Node sends as separate lines. */
function headerLists(headers: readonly OutgoingHeader[]): http.OutgoingHttpHeaders {
  const lists = new Map<string, { name: string; values: string[] }>();
  for (const { name, value } of headers) {
    const key = name.toLowerCase();
    const list = lists.get(key);
    if (list) list.values.push(value.text);
    else lists.set(key, { name, values: [value.text] });
  }
  return Object.fromEntries(
    [...lists.values()].map(({ name, values }) => [name, values.length === 1 ? values[0] : values])
  );
}

export interface Upgraded {
  socket: Duplex;
  /** What came right behind the head. */
  first: Buffer;
}

/** What `read` gets of a hop besides its reply. */
export interface HopControl {
  /** Aborts at a cancel and at the time limit. */
  signal: AbortSignal;
  /** What to say when the way to the server is what cut the body off. */
  explainLoss(failure: unknown): Promise<string | undefined>;
  /** From here on the connection may last as long as it likes: the time limit is over. */
  goLive(): void;
  /** Ends the body here. Reading it fails then, and whoever did this knows why. */
  cutBody(): void;
  /** The connection itself, when the server took it over. The body is empty then. */
  upgraded?: Upgraded;
  /** The body is there. What is done with it after this is no part of the request's time. */
  markEnd(): void;
}

/**
 * Sends one request on a connection of its own, and hands the reply to `read`. When `read` ends, the connection does too,
 * whether or not the body was read. A kept one goes on if it was read to its end. An abort or the time limit ends it at
 * once: `signal` then has the reason.
 */
export async function performHop<T>(
  options: HopOptions,
  read: (head: ReplyHead, body: AsyncIterable<Buffer>, control: HopControl) => Promise<T>
): Promise<HopResult<T>> {
  const { url, timeoutMs, network, kept } = options;
  const clock = new Clock();
  const limit = new AbortController();
  const timer = timeoutMs
    ? setTimeout(
        () => limit.abort(new TimeoutError(`There was no full reply within ${timeoutMs} ms.`)),
        timeoutMs
      )
    : undefined;
  const signal = AbortSignal.any([options.signal, limit.signal]);
  const opened: Closable[] = [];
  const open = (closable: Closable): void => {
    opened.push(closable);
    if (signal.aborted) closable.destroy(signal.reason as Error);
  };
  const stop = (): void => opened.forEach(closable => closable.destroy(signal.reason as Error));
  signal.addEventListener('abort', stop, { once: true });
  let tunnel: Tunnel | undefined;
  try {
    signal.throwIfAborted();
    const target = new URL(url.text);
    let request: http.ClientRequest;
    const { openTunnel } = network;
    if (openTunnel) {
      const openOne = (): Promise<Tunnel> => openTunnel(target, signal);
      tunnel = await (kept ? kept.tunnelOf(openOne) : openOne());
      options.onRoute?.(tunnel.name);
      request = startRoutedRequest(options, target, tunnel);
    } else {
      request = await startRequest(options, target, clock, open);
    }
    open(request);
    const { response, tls, upgraded } = await replyTo(request, options, clock);
    open(response);
    if (upgraded) open(upgraded.socket);
    const head: ReplyHead = {
      status: response.statusCode ?? 0,
      statusText: response.statusMessage ?? '',
      httpVersion: response.httpVersion,
      rawHeaders: response.rawHeaders,
      headers: response.headers,
      // To an HTTPS proxy, plain HTTP goes over TLS that is not the server's.
      tls: target.protocol === 'https:' ? tls : undefined
    };
    const value = await read(head, response as AsyncIterable<Buffer>, {
      signal,
      upgraded,
      goLive: () => clearTimeout(timer),
      cutBody: () => void response.destroy(),
      explainLoss: async failure => tunnel?.explain(failure, options.signal),
      markEnd: () => clock.mark('end')
    });
    clock.mark('end');
    return { head, timings: clock.timings(), value };
  } catch (err) {
    options.signal.throwIfAborted();
    const timings = clock.timings();
    if (limit.signal.aborted && network.openTunnel && !tunnel) {
      const what = 'The saved host or cluster this environment goes through';
      throw new HopError(`${what} could not be reached within ${timeoutMs} ms.`, timings);
    }
    const reason: unknown = limit.signal.aborted ? limit.signal.reason : err;
    throw new HopError(
      await failureText(reason, new URL(url.text).host, tunnel, options.signal),
      timings
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    for (const closable of opened) if (!kept?.holds(closable)) closable.destroy();
    if (!kept) tunnel?.hangUp();
  }
}

async function failureText(
  reason: unknown,
  host: string,
  tunnel: Tunnel | undefined,
  signal: AbortSignal
): Promise<string> {
  if (reason instanceof ExplainedError) return reason.message;
  if (!tunnel) return connectionErrorText(reason, host);
  return (await tunnel.explain(reason, signal)) ?? routedErrorText(reason, host, tunnel.name);
}

/** What every request of a hop has, whichever way it goes. */
const commonOptions = ({ method, headers }: HopOptions, target: URL): http.RequestOptions => ({
  path: `${target.pathname}${target.search}`,
  method,
  headers: headerLists(headers),
  maxHeaderSize: MAX_HEADER_BYTES
});

/** Sends into a tunnel. The server is still the URL's: its name is what TLS asks for and checks. */
function startRoutedRequest(
  options: HopOptions,
  target: URL,
  { socketPath }: Tunnel
): http.ClientRequest {
  const { network, usesClientCertificate, kept } = options;
  return requesterFor(target).request({
    ...commonOptions(options, target),
    socketPath,
    agent: kept?.agentFor(target) ?? false,
    ...(target.protocol === 'https:' && {
      ...identityOptions(dialledHost(target)),
      rejectUnauthorized: network.verifiesCertificates,
      secureContext: network.secureContext(usesClientCertificate)
    })
  });
}

/** Opens the way to the server: directly, or through the proxy, and then never around it. */
async function startRequest(
  options: HopOptions,
  target: URL,
  clock: Clock,
  open: (closable: Closable) => void
): Promise<http.ClientRequest> {
  const { network, usesClientCertificate, kept } = options;
  const isSecure = target.protocol === 'https:';
  const proxy = network.proxyFor(target);
  const common = commonOptions(options, target);
  // One that reads what goes through it would not understand a WebSocket.
  if (proxy && (isSecure || options.upgrades)) {
    const openOne = async (): Promise<Socket> => {
      const { socket, connectedAt } = await connectThrough(
        proxy,
        target,
        network,
        usesClientCertificate,
        closable => {
          kept?.hold(closable);
          open(closable);
        }
      );
      clock.mark('connect', connectedAt);
      if (isSecure) clock.mark('tls');
      return socket;
    };
    if (kept) return http.request({ ...common, agent: await kept.openedAgent(openOne) });
    const socket = await openOne();
    return http.request({
      ...common,
      headers: options.upgrades ? common.headers : { ...common.headers, Connection: 'close' },
      // With `agent: false`, Node ignores this and dials the target itself.
      createConnection: () => socket
    });
  }
  if (proxy) {
    const toProxy = proxyRequestOptions(proxy, network);
    const request = requesterFor(proxy.url).request({
      ...common,
      ...toProxy,
      agent: kept?.agentFor(proxy.url) ?? false,
      path: `${target.origin}${common.path}`,
      headers: { ...common.headers, ...toProxy.headers }
    });
    // Before a reply, what fails is the way to the proxy.
    request.prependOnceListener('error', err => {
      request.emit('proxy-error', proxyError(proxy, err));
    });
    return request;
  }
  return requesterFor(target).request({
    ...common,
    hostname: dialledHost(target),
    port: target.port || undefined,
    agent: kept?.agentFor(target) ?? false,
    // Said outright: an environment variable can turn the default off, and a `Host` header would give the name to check.
    ...(isSecure && {
      ...identityOptions(dialledHost(target)),
      rejectUnauthorized: network.verifiesCertificates,
      secureContext: network.secureContext(usesClientCertificate)
    })
  });
}

function replyTo(
  request: http.ClientRequest,
  { body, upgrades }: Pick<HopOptions, 'body' | 'upgrades'>,
  clock: Clock
): Promise<{ response: http.IncomingMessage; tls?: HttpTlsInfo; upgraded?: Upgraded }> {
  return new Promise((resolve, reject) => {
    request.once('proxy-error', reject);
    request.on('error', reject);
    // For a request that ends without either; after them, it changes nothing.
    request.once('close', () => reject(new Error('the connection closed')));
    request.once('response', response => {
      clock.mark('head');
      // The loop that reads the body reports its errors; one outside of it must not end the process.
      response.on('error', () => {});
      // Now: a short reply can lose its socket before the promise goes on.
      resolve({ response, tls: tlsInfoOf(response.socket) });
    });
    if (upgrades) {
      request.once('upgrade', (response, socket, first) => {
        clock.mark('head');
        // Until someone reads it; an error must not end the process.
        socket.on('error', () => {});
        resolve({ response, tls: tlsInfoOf(socket), upgraded: { socket, first } });
      });
    }
    request.once('socket', socket => {
      socket.once('lookup', () => clock.mark('dns'));
      socket.once('connect', () => clock.mark('connect'));
      socket.once('secureConnect', () => clock.mark('tls'));
    });
    request.once('finish', () => clock.mark('sent'));
    if (!body) {
      request.end();
      return;
    }
    // A file that cannot be read ends the request; its error is the reason.
    pipeline(Readable.from(body.chunks()), request, err => {
      if (err) reject(err);
    });
  });
}
