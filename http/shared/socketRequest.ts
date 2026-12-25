import type { HttpRequestTemplate } from './collection.types';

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

/** An address that starts with `ws:` makes a request one for a WebSocket. */
export const withSocketOfUrl = (
  patch: Partial<HttpRequestTemplate>,
  { socket }: Pick<HttpRequestTemplate, 'socket'>
): Partial<HttpRequestTemplate> =>
  !socket && patch.url !== undefined && SOCKET_URL.test(patch.url)
    ? { socket: {}, ...patch }
    : patch;

/** The address of a WebSocket as a user writes it. It is sent as `http:`. */
export const socketUrl = (url: string): string => url.replace(/^http(s?):/i, 'ws$1:');
