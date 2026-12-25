import http from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import type { SecureContext, TLSSocket } from 'node:tls';
import type { OutgoingHeader } from '@ext/http/shared/headers';
import type { MarkedText } from '@ext/http/shared/markedText';
import type { HttpTimings, HttpTlsInfo } from '@ext/http/shared/send.types';
import { connectionErrorText } from './connectionErrors';
import { FileError, type OpenedBody } from './requestBody';

/** Enough for any real server; Node's own limit of 16 KB is not. */
const MAX_HEADER_BYTES = 256 * 1024;

export interface HopOptions {
  method: string;
  url: MarkedText;
  /** Everything to send, `Host` and `Content-Length` included. */
  headers: readonly OutgoingHeader[];
  body?: OpenedBody;
  timeoutMs?: number;
  /** For `https`. */
  secureContext(): SecureContext;
  signal: AbortSignal;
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
export class TimeoutError extends Error {}

function tlsInfoOf(socket: Socket): HttpTlsInfo | undefined {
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
    validTo: valid_to ?? ''
  };
}

/** When each step of a request ended, in the order they happen. */
class Clock {
  private readonly startedAt = performance.now();
  private readonly marks: Partial<
    Record<'dns' | 'connect' | 'tls' | 'sent' | 'head' | 'end', number>
  > = {};

  mark(step: keyof Clock['marks']): void {
    this.marks[step] ??= performance.now();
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

/**
 * Sends one request on a connection of its own, and hands the reply to `read`. When `read` ends, the connection does too,
 * whether or not the body was read. An abort or the time limit ends it at once: `signal` then has the reason.
 */
export async function performHop<T>(
  options: HopOptions,
  read: (head: ReplyHead, body: AsyncIterable<Buffer>, signal: AbortSignal) => Promise<T>
): Promise<HopResult<T>> {
  const { url, timeoutMs } = options;
  const clock = new Clock();
  const limit = new AbortController();
  const timer = timeoutMs
    ? setTimeout(
        () => limit.abort(new TimeoutError(`There was no full reply within ${timeoutMs} ms.`)),
        timeoutMs
      )
    : undefined;
  const signal = AbortSignal.any([options.signal, limit.signal]);
  let request: http.ClientRequest | undefined;
  let response: http.IncomingMessage | undefined;
  const stop = (): void => {
    request?.destroy(signal.reason as Error);
    response?.destroy(signal.reason as Error);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const target = new URL(url.text);
    const isSecure = target.protocol === 'https:';
    request = (isSecure ? https : http).request({
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: options.method,
      headers: headerLists(options.headers),
      agent: false,
      maxHeaderSize: MAX_HEADER_BYTES,
      // Said outright: an environment variable can turn the default off.
      ...(isSecure && { rejectUnauthorized: true, secureContext: options.secureContext() })
    });
    const reply = await replyTo(request, options.body, clock);
    response = reply.response;
    const head: ReplyHead = {
      status: response.statusCode ?? 0,
      statusText: response.statusMessage ?? '',
      httpVersion: response.httpVersion,
      rawHeaders: response.rawHeaders,
      headers: response.headers,
      tls: reply.tls
    };
    const value = await read(head, response as AsyncIterable<Buffer>, signal);
    clock.mark('end');
    return { head, timings: clock.timings(), value };
  } catch (err) {
    options.signal.throwIfAborted();
    const reason = limit.signal.aborted ? limit.signal.reason : err;
    throw new HopError(
      reason instanceof TimeoutError || reason instanceof FileError
        ? reason.message
        : connectionErrorText(reason, new URL(url.text).host),
      clock.timings()
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    request?.destroy();
  }
}

function replyTo(
  request: http.ClientRequest,
  body: OpenedBody | undefined,
  clock: Clock
): Promise<{ response: http.IncomingMessage; tls?: HttpTlsInfo }> {
  return new Promise((resolve, reject) => {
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
