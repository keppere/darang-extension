import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { errorCode } from '@shared/utils/errors';
import { isLoopbackHost } from '@shared/utils/localConnection';

const TIME_LIMIT_MS = 5 * 60_000;
const DEFAULT_PATH = '/callback';
const MAX_REASON_LENGTH = 300;

/** Where the browser comes back to: on this device, at a port that is known before the sign-in starts. */
export interface CallbackAddress {
  host: string;
  /** 0 for any free one. */
  port: number;
  path: string;
  /** As the provider must be told it, when the user wrote one: providers compare it letter by letter. */
  redirectUrl?: string;
}

/** `undefined` for an address that is not on this device or names no port, and for one with a variable in it. */
export function readCallbackAddress(redirectUrl: string | undefined): CallbackAddress | undefined {
  const text = redirectUrl?.trim();
  if (!text) return { host: '127.0.0.1', port: 0, path: DEFAULT_PATH };
  if (/[{}]/.test(text) || !URL.canParse(text)) return undefined;
  const { protocol, hostname, port, pathname, username, password, search, hash } = new URL(text);
  const isPlain = username === '' && password === '' && search === '' && hash === '';
  if (protocol !== 'http:' || !isLoopbackHost(hostname) || !Number(port) || !isPlain) {
    return undefined;
  }
  const host = hostname === '[::1]' ? '::1' : /^127\./.test(hostname) ? hostname : '127.0.0.1';
  return { host, port: Number(port), path: pathname, redirectUrl: text };
}

export type CallbackResult = { ok: true; code: string } | { ok: false; message: string };

export interface OAuthCallback {
  /** What the provider is told to come back to. */
  redirectUrl: string;
  /** For the browser, which has 5 minutes from now. Rejects when it is cancelled. */
  wait(): Promise<CallbackResult>;
  close(): void;
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
const isSame = (one: string, other: string): boolean => timingSafeEqual(digest(one), digest(other));

const page = (message: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Darang</title><p>${message}</p>`;

function answer(response: http.ServerResponse, status: number, message: string): void {
  response
    .writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      Connection: 'close'
    })
    .end(page(message));
}

function readResult(params: URLSearchParams): CallbackResult {
  const error = params.get('error');
  if (error !== null) {
    const reason = params.get('error_description') || error || 'no reason given';
    return {
      ok: false,
      message: `The provider refused the sign-in: ${reason.slice(0, MAX_REASON_LENGTH)}`
    };
  }
  const code = params.get('code');
  if (!code) return { ok: false, message: 'The provider came back without a sign-in code.' };
  return { ok: true, code };
}

function listen(server: http.Server, { host, port }: CallbackAddress): Promise<number> {
  return new Promise((resolve, reject) => {
    // It stays: one that comes later must not end the app.
    server.on('error', err => {
      const reason =
        errorCode(err) === 'EADDRINUSE'
          ? `Another program uses port ${port}, which the redirect address names.`
          : 'Darang could not wait for the browser on this device.';
      reject(new Error(reason, { cause: err }));
    });
    server.listen({ host, port, exclusive: true }, () =>
      resolve((server.address() as AddressInfo).port)
    );
  });
}

/** Waits for the browser to come back with `state`, once. */
export async function listenForCallback(
  address: CallbackAddress,
  state: string,
  signal: AbortSignal
): Promise<OAuthCallback> {
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<CallbackResult>();
  // The sign-in can fail before anyone waits for this.
  promise.catch(() => undefined);
  let isDone = false;
  const server = http.createServer((request, response) => {
    const base = 'http://localhost';
    const asked = URL.canParse(request.url ?? '', base)
      ? new URL(request.url ?? '', base)
      : undefined;
    const searchParams = asked?.searchParams ?? new URLSearchParams();
    // `getAll`: a second `state` or `code` could say something else to whoever reads the other one.
    const isRepeated = ['state', 'code'].some(name => searchParams.getAll(name).length > 1);
    if (request.method !== 'GET' || asked?.pathname !== address.path) {
      answer(response, 404, 'There is nothing here.');
    } else if (isDone || isRepeated || !isSame(searchParams.get('state') ?? '', state)) {
      // Any page can call this address, so a wrong state must not end the user's sign-in.
      answer(response, 400, 'This is not the sign-in Darang is waiting for.');
    } else {
      isDone = true;
      const result = readResult(searchParams);
      const message = result.ok
        ? 'You can close this page and go back to Darang.'
        : 'The sign-in failed. Darang says why.';
      answer(response, 200, message);
      resolve(result);
      close();
    }
  });
  const onAbort = (): void => {
    close();
    reject(signal.reason as Error);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (): Promise<CallbackResult> => {
    if (!isDone) {
      timer = setTimeout(() => {
        resolve({ ok: false, message: 'Nobody signed in within 5 minutes. Start again.' });
        close();
      }, TIME_LIMIT_MS);
    }
    return promise;
  };
  function close(): void {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    server.close();
    // The browser may still be reading its answer.
    if (isDone) server.closeIdleConnections();
    else server.closeAllConnections();
  }
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const port = await listen(server, address);
    // It was cancelled while the port was being opened.
    if (signal.aborted) server.close();
    signal.throwIfAborted();
    const host = address.host === '::1' ? '[::1]' : address.host;
    return {
      redirectUrl: address.redirectUrl ?? `http://${host}:${port}${address.path}`,
      wait,
      close
    };
  } catch (err) {
    close();
    throw err;
  }
}
