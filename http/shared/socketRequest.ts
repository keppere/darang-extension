import type { HttpRequestTemplate, HttpSocket } from './collection.types';

/** Stands where others show their method. */
export const SOCKET_LABEL = 'WS';

export const NO_SOCKET_COMMAND =
  'This request opens a WebSocket, which cannot be written as a command or as code for one request.';

const SOCKET_URL = /^\s*wss?:\/\//i;

export const methodLabelOf = ({
  method,
  socket
}: Pick<HttpRequestTemplate, 'method' | 'socket'>): string =>
  socket ? SOCKET_LABEL : method.trim().toUpperCase();

/**
 * An address that now starts with `ws:` makes a request one for a WebSocket, with what `draft` has. One that did before is
 * a request whose user chose a method since.
 */
export const withSocketOfUrl = (
  patch: Partial<HttpRequestTemplate>,
  { socket, url }: Pick<HttpRequestTemplate, 'socket' | 'url'>,
  draft: HttpSocket = {}
): Partial<HttpRequestTemplate> =>
  !socket && patch.url !== undefined && SOCKET_URL.test(patch.url) && !SOCKET_URL.test(url)
    ? { socket: draft, ...patch }
    : patch;

/** The address of a WebSocket as a user writes it. It is sent as `http:`. */
export const socketUrl = (url: string): string => url.replace(/^http(s?):/i, 'ws$1:');
