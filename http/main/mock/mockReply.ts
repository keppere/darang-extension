import { validateHeaderName, validateHeaderValue, type ServerResponse } from 'node:http';
import type { MockExample, MockRoute } from '@ext/http/shared/mock/mock.types';

const MAX_LISTED_ROUTES = 20;

/** About this connection and this text, not the one the reply was saved from. */
const OWN_HEADERS = new Set([
  'content-length',
  'transfer-encoding',
  'content-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'trailer',
  'date',
  'cross-origin-resource-policy'
]);
/** A saved reply can carry the permissions its server gave. Which page may read this one is the user's to say. */
const isOwnHeader = (name: string): boolean =>
  OWN_HEADERS.has(name) || name.startsWith('access-control-');

const BODILESS = new Set([204, 205, 304]);

function isSendable(name: string, value: string): boolean {
  try {
    validateHeaderName(name);
    validateHeaderValue(name, value);
    return true;
  } catch {
    return false;
  }
}

/** Sends a saved reply. What Node refuses of it is left out: it can come from anywhere. */
export function sendExample(
  response: ServerResponse,
  { status, statusText, headers, body = '' }: MockExample,
  { isHead }: { isHead: boolean }
): void {
  response.statusCode = status;
  if (statusText !== '' && isSendable('status', statusText)) response.statusMessage = statusText;
  for (const { name, value } of headers) {
    if (!isOwnHeader(name.toLowerCase()) && isSendable(name, value)) {
      response.appendHeader(name, value);
    }
  }
  if (BODILESS.has(status)) {
    response.end();
    return;
  }
  const bytes = Buffer.from(body, 'utf8');
  response.setHeader('Content-Length', bytes.length);
  response.end(isHead ? undefined : bytes);
}

export function sendProblem(
  response: ServerResponse,
  status: number,
  problem: { error: string; [detail: string]: unknown }
): void {
  const bytes = Buffer.from(JSON.stringify(problem, null, 2), 'utf8');
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Length', bytes.length);
  response.end(response.req.method === 'HEAD' ? undefined : bytes);
}

export function sendNoRoute(
  response: ServerResponse,
  request: string,
  routes: readonly MockRoute[]
): void {
  sendProblem(response, 404, {
    error: `This mock server has no route for ${request}.`,
    routes: routes.slice(0, MAX_LISTED_ROUTES).map(({ method, path }) => `${method} ${path}`),
    routeCount: routes.length
  });
}

/** Without this, a page that may not read a reply could still show it as a picture or run it as a script. */
export function limitToOwnPages(response: ServerResponse): void {
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

/** Lets the page that asks read the reply, without its cookies or its sign-in. */
export function allowOrigin(response: ServerResponse, origin: string): void {
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Expose-Headers', '*');
  response.setHeader('Vary', 'Origin');
}
