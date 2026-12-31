import { createServer, type AddressInfo, type Server, type Socket } from 'net';
import type { Duplex } from 'stream';

export interface SocksTarget {
  host: string;
  port: number;
}

export type SocksConnectHandler = (
  socket: Socket,
  target: SocksTarget,
  callback: (err: Error | null, channel?: Duplex) => void
) => void;

export interface SocksServerOptions {
  port: number;
  onConnect: SocksConnectHandler;
  onError?: (err: NodeJS.ErrnoException) => void;
  maxConnections?: number;
  handshakeTimeoutMs?: number;
}

export interface SocksServerInstance {
  servers: Server[];
  sockets: Set<Socket>;
  close(): void;
}

const DEFAULT_MAX_CONNECTIONS = 512;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_REQUEST_BUFFER_BYTES = 512;

/**
 * Bridge two streams with independent half-close semantics.
 * Circular pipeline(a, b, a) destroys both streams when either side half-closes (e.g. HTTP client FIN),
 * which cuts off response data prematurely.
 */
export function bridgeStreams(
  a: Socket,
  b: Duplex,
  onDone?: () => void,
  safetyTimeoutMs = 10_000
): void {
  a.pipe(b, { end: true });
  b.pipe(a, { end: true });

  let done = false;
  let safetyTimer: NodeJS.Timeout | null = null;

  const finish = () => {
    if (done) return;
    done = true;
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    try {
      a.destroy();
    } catch {
      // ignore
    }
    try {
      b.destroy();
    } catch {
      // ignore
    }
    onDone?.();
  };

  const startSafetyTimer = () => {
    if (!safetyTimer && !done) {
      safetyTimer = setTimeout(() => {
        finish();
      }, safetyTimeoutMs);
      if (typeof safetyTimer.unref === 'function') {
        safetyTimer.unref();
      }
    }
  };

  a.on('error', finish);
  b.on('error', finish);
  // Gone while the channel was still opening: its 'close' will not come again.
  if (a.destroyed) {
    finish();
    return;
  }

  // A half-close from the client (HTTP/1.0, a query sent then FIN) must not cut the reply short:
  // the other direction keeps flowing for as long as the upstream wants. No timer runs here.
  a.on('end', () => {
    try {
      if (!b.writableEnded) b.end();
    } catch {
      // ignore
    }
  });

  // The upstream finished: the client gets its FIN (via the pipe) and a bounded time to close,
  // so a client that never closes cannot hold the connection slot forever.
  b.on('end', () => {
    try {
      if (!a.writableEnded) a.end();
    } catch {
      // ignore
    }
    startSafetyTimer();
  });

  // The client socket is gone, so nothing written to it can arrive: tear the upstream down too.
  a.on('close', finish);

  b.on('close', () => {
    try {
      if (!a.writableEnded) a.end();
    } catch {
      // ignore
    }
    startSafetyTimer();
  });
}

/**
 * Handle a single SOCKS5 connection state machine.
 */
export function handleSocksConnection(
  socket: Socket,
  onConnect: SocksConnectHandler,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS
): void {
  let state: 'WAIT_VERSION_METHODS' | 'WAIT_REQUEST' | 'CONNECTING' | 'CONNECTED' | 'CLOSED' =
    'WAIT_VERSION_METHODS';
  let buffer = Buffer.alloc(0);

  let leftover = Buffer.alloc(0);

  const cleanup = () => {
    state = 'CLOSED';
    socket.destroy();
  };

  // An absolute deadline, not socket.setTimeout (an inactivity timer that a client trickling one
  // byte every few seconds would keep resetting).
  const handshakeDeadline = setTimeout(cleanup, handshakeTimeoutMs);
  socket.once('close', () => clearTimeout(handshakeDeadline));
  socket.on('error', cleanup);

  const onEnd = () => {
    // If client ends or closes during handshake (before CONNECT), abort immediately
    cleanup();
  };
  socket.on('end', onEnd);

  const processBuffer = () => {
    if (state === 'WAIT_VERSION_METHODS') {
      if (buffer.length < 2) return;
      if (buffer[0] !== 0x05) {
        cleanup();
        return;
      }
      const nMethods = buffer[1];
      if (buffer.length < 2 + nMethods) return;

      let hasNoAuth = false;
      for (let i = 0; i < nMethods; i++) {
        if (buffer[2 + i] === 0x00) {
          hasNoAuth = true;
          break;
        }
      }

      buffer = buffer.subarray(2 + nMethods);

      if (!hasNoAuth) {
        cleanup();
        return;
      }

      socket.write(Buffer.from([0x05, 0x00]));
      state = 'WAIT_REQUEST';
    }

    if (state === 'WAIT_REQUEST') {
      if (buffer.length < 4) return;
      if (buffer[0] !== 0x05) {
        cleanup();
        return;
      }
      const cmd = buffer[1];
      if (cmd !== 0x01) {
        // Command not supported (REP 0x07)
        state = 'CLOSED';
        socket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]), () => socket.destroy());
        return;
      }
      const atyp = buffer[3];
      let host = '';
      let port = 0;
      let requestLength = 0;

      if (atyp === 0x01) {
        // IPv4: 4 bytes IP + 2 bytes port = 10 bytes total
        if (buffer.length < 10) return;
        host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
        port = buffer.readUInt16BE(8);
        requestLength = 10;
      } else if (atyp === 0x03) {
        // Domain name: 1 byte len + domainLen bytes + 2 bytes port
        if (buffer.length < 5) return;
        const domainLen = buffer[4];
        if (domainLen < 1 || domainLen > 255) {
          cleanup();
          return;
        }
        if (buffer.length < 7 + domainLen) return;
        host = buffer.toString('utf8', 5, 5 + domainLen);
        port = buffer.readUInt16BE(5 + domainLen);
        requestLength = 7 + domainLen;
      } else if (atyp === 0x04) {
        // IPv6: 16 bytes IP + 2 bytes port = 22 bytes total
        if (buffer.length < 22) return;
        const parts: string[] = [];
        for (let i = 0; i < 16; i += 2) {
          parts.push(buffer.readUInt16BE(4 + i).toString(16));
        }
        host = parts.join(':');
        port = buffer.readUInt16BE(20);
        requestLength = 22;
      } else {
        // Address type not supported (REP 0x08)
        state = 'CLOSED';
        socket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]), () => socket.destroy());
        return;
      }

      leftover = Buffer.concat([leftover, buffer.subarray(requestLength)]);
      buffer = Buffer.alloc(0);
      state = 'CONNECTING';

      socket.pause();

      onConnect(socket, { host, port }, (err, channel) => {
        if (state === 'CLOSED' || socket.destroyed) {
          channel?.destroy();
          return;
        }
        if (err || !channel) {
          channel?.destroy();
          // Connection refused (REP 0x05)
          state = 'CLOSED';
          socket.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]), () =>
            socket.destroy()
          );
          return;
        }

        // CONNECT succeeded: remove handshake listeners & clear timeout immediately
        socket.removeListener('data', onData);
        socket.removeListener('end', onEnd);
        clearTimeout(handshakeDeadline);
        socket.setTimeout(0);
        state = 'CONNECTED';

        // SOCKS5 success reply (REP 0x00)
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));

        if (leftover.length > 0) {
          channel.write(leftover);
        }

        // pipe() inside bridgeStreams resumes the paused socket once a consumer is attached.
        bridgeStreams(socket, channel);
      });
    }
  };

  const onData = (chunk: Buffer) => {
    if (state === 'CONNECTED' || state === 'CLOSED') return;
    if (state === 'CONNECTING') {
      leftover = Buffer.concat([leftover, chunk]);
      return;
    }
    buffer = Buffer.concat([buffer, chunk]);
    processBuffer();
    if (
      (state === 'WAIT_VERSION_METHODS' || state === 'WAIT_REQUEST') &&
      buffer.length > MAX_REQUEST_BUFFER_BYTES
    ) {
      cleanup();
    }
  };

  socket.on('data', onData);
}

/**
 * Creates dual-stack loopback SOCKS5 servers (IPv4 127.0.0.1 and IPv6 ::1).
 */
export function createSocksServer(options: SocksServerOptions): SocksServerInstance {
  const {
    port,
    onConnect,
    onError,
    maxConnections = DEFAULT_MAX_CONNECTIONS,
    handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS
  } = options;

  const sockets = new Set<Socket>();
  const servers: Server[] = [];

  const onConnection = (socket: Socket) => {
    if (sockets.size >= maxConnections) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    handleSocksConnection(socket, onConnect, handshakeTimeoutMs);
  };

  const server4 = createServer({ allowHalfOpen: true }, onConnection);
  // Without a listener an EADDRINUSE would be an uncaught 'error' event in the main process.
  server4.on('error', err => {
    if (onError) onError(err);
  });
  server4.listen(port, '127.0.0.1');
  servers.push(server4);

  const server6 = createServer({ allowHalfOpen: true }, onConnection);
  server6.on('error', () => {
    // IPv6 loopback is optional bonus
    server6.close();
  });
  const listen6 = (p: number) => server6.listen({ port: p, host: '::1', ipv6Only: true });
  if (port === 0) {
    // An ephemeral port must be the same on both families.
    server4.once('listening', () => listen6((server4.address() as AddressInfo).port));
  } else {
    listen6(port);
  }
  servers.push(server6);

  const close = () => {
    for (const server of servers) {
      try {
        server.close();
      } catch {
        // ignore
      }
    }
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
  };

  return {
    servers,
    sockets,
    close
  };
}
