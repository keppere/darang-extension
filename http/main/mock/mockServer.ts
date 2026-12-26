import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { errorMessage } from '@shared/utils/errors';
import { sleep } from '@shared/utils/async';
import {
  chooseExample,
  compileRoutes,
  findRoute,
  loggedPath,
  type CompiledRoute
} from '@ext/http/shared/mock/matchRequest';
import type { MockLogEntry, MockResult, MockSettings } from '@ext/http/shared/mock/mock.types';
import { allowOrigin, limitToOwnPages, sendExample, sendNoRoute, sendProblem } from './mockReply';

/** Never an option: nothing outside this machine may reach it. */
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CONNECTIONS = 100;

const LIMITS = {
  headersTimeout: 10_000,
  requestTimeout: 30_000,
  keepAliveTimeout: 5_000,
  connectionsCheckingInterval: 2_000
};
/** Longer than the longest delay, during which a connection is idle too. */
const IDLE_MS = 30_000;

export interface MockServer {
  readonly port: number;
  update(settings: MockSettings): void;
  /** Ends every connection, and resolves once the port is free. */
  close(): Promise<void>;
}

export interface MockServerEvents {
  onRequest(entry: Omit<MockLogEntry, 'id'>): void;
  /** It stopped listening by itself. */
  onFailure(message: string): void;
}

/** Another name for this machine is a web page's doing, whose own name was made to lead here. */
const isOwnHost = (host: string | undefined, port: number): boolean =>
  host !== undefined &&
  [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());

const textOf = (header: string | string[] | undefined): string | undefined =>
  Array.isArray(header) ? header[0] : header;

/** Reads a body and forgets it. Resolves to whether it was short enough. */
function drain(request: IncomingMessage): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) return;
      request.pause();
      resolve(false);
    });
    request.once('end', () => resolve(true));
    request.once('error', reject);
    request.once('close', () => reject(new Error('The client left.')));
  });
}

/** Starts listening. Rejects with Node's error when it cannot. */
export async function startMockServer(
  port: number | undefined,
  settings: MockSettings,
  { onRequest, onFailure }: MockServerEvents
): Promise<MockServer> {
  let current = settings;
  let routes: CompiledRoute[] = compileRoutes(settings.routes);
  let ownPort = 0;

  /** Answers, and says with what. */
  async function answer(
    request: IncomingMessage,
    response: ServerResponse,
    left: AbortSignal
  ): Promise<MockResult> {
    const { method = '', url = '', headers } = request;
    if (!isOwnHost(headers.host, ownPort)) {
      response.setHeader('Connection', 'close');
      sendProblem(response, 403, {
        error: `This mock server answers only at http://${HOST}:${ownPort}.`
      });
      return { kind: 'refused-host' };
    }
    if (!(await drain(request))) {
      response.setHeader('Connection', 'close');
      response.once('finish', () => request.destroy());
      sendProblem(response, 413, { error: 'This mock server takes bodies of up to 1 MB.' });
      return { kind: 'too-large' };
    }
    // Read after the body, so that a change made meanwhile counts.
    const { allowsWebPages, delayMs } = current;
    const { origin } = headers;
    const wantedMethod = textOf(headers['access-control-request-method']);
    if (allowsWebPages && origin !== undefined && method === 'OPTIONS' && wantedMethod) {
      allowOrigin(response, origin);
      response.setHeader('Access-Control-Allow-Methods', wantedMethod);
      const wantedHeaders = textOf(headers['access-control-request-headers']);
      if (wantedHeaders) response.setHeader('Access-Control-Allow-Headers', wantedHeaders);
      response.statusCode = 204;
      response.end();
      return { kind: 'preflight' };
    }
    if (delayMs > 0) await sleep(delayMs, left);

    const route = findRoute(routes, method, url);
    const example =
      route &&
      chooseExample(route, {
        name: textOf(headers['x-mock-example']),
        status: textOf(headers['x-mock-status'])
      });
    if (!allowsWebPages) limitToOwnPages(response);
    else if (origin !== undefined) allowOrigin(response, origin);
    if (!route) {
      sendNoRoute(response, `${method} ${loggedPath(url)}`, current.routes);
      return { kind: 'no-match' };
    }
    if (!example) {
      sendProblem(response, 404, {
        error: 'The request has no example with the name or the status that was asked for.',
        examples: route.examples.map(({ name, status }) => ({ name, status }))
      });
      return { kind: 'no-match' };
    }
    sendExample(response, example, { isHead: method === 'HEAD' });
    return { kind: 'example', name: example.name };
  }

  const server = createServer(LIMITS, (request, response) => {
    const at = Date.now();
    const left = new AbortController();
    const note = (result: MockResult, status?: number): void =>
      onRequest({
        at,
        method: request.method ?? '',
        path: loggedPath(request.url ?? ''),
        status,
        result
      });
    response.once('close', () => left.abort(new Error('The client left.')));
    // One connection that breaks is that client's matter.
    response.on('error', () => left.abort());
    answer(request, response, left.signal).then(
      result => note(result, response.statusCode),
      () => {
        request.destroy();
        note({ kind: 'left' });
      }
    );
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.timeout = IDLE_MS;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: HOST, port: port ?? 0 }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  ownPort = (server.address() as AddressInfo).port;
  server.on('error', err => onFailure(errorMessage(err)));

  return {
    port: ownPort,
    update(next) {
      current = next;
      routes = compileRoutes(next.routes);
    },
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}
