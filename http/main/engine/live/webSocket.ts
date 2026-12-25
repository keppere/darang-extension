import type { Duplex } from 'node:stream';
import { errorMessage } from '@shared/utils/errors';
import { LIVE_LIMITS } from '@ext/http/shared/live.types';
import {
  CLOSE,
  closePayload,
  frameOf,
  MessageReader,
  SocketError,
  type SocketMessage
} from './frames';

/** Frames that wait for a server which does not read. */
const MAX_WAITING_BYTES = 4 * 1024 * 1024;

export interface SocketTimes {
  /** Silence after which the server is asked whether it is still there. */
  quietMs: number;
  /** How long a server may take to answer our close. */
  closeMs: number;
}
const TIMES: SocketTimes = { quietMs: 30_000, closeMs: 2000 };

/** How a WebSocket ended. */
export interface SocketEnd {
  by: 'server' | 'user' | 'loss';
  code?: number;
  reason: string;
  /** What was wrong, unless one side closed it as it should. */
  problem?: string;
}

export type ReceivedMessage =
  { kind: 'text'; text: string; size: number } | { kind: 'binary'; bytes: Buffer };

export interface SocketOptions {
  /** Bytes that came with the server's answer to the handshake. */
  first: Buffer;
  take(message: ReceivedMessage): void;
  signal: AbortSignal;
  times?: SocketTimes;
}

/** A WebSocket after its handshake. It lets go of the connection when it ends, and does not wait for the server on an abort. */
export class WebSocketSession {
  private readonly reader = new MessageReader(LIVE_LIMITS.message);
  private readonly outcome = Promise.withResolvers<SocketEnd>();
  private readonly times: SocketTimes;
  private isStopping = false;
  private isOver = false;
  private unansweredPings = 0;
  private quietTimer: NodeJS.Timeout | undefined;
  private closeTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly socket: Duplex,
    private readonly options: SocketOptions
  ) {
    this.times = options.times ?? TIMES;
    // Nobody may be waiting yet.
    this.outcome.promise.catch(() => undefined);
    // It stays: an error after the end must not end the process.
    socket.on('error', err => this.lose(errorMessage(err)));
    socket.once('close', () => this.lose('the connection closed'));
    socket.once('end', () => this.lose('the server hung up'));
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    options.signal.addEventListener('abort', this.abort, { once: true });
    if (options.signal.aborted) {
      this.abort();
      return;
    }
    this.waitForSilence();
    this.receive(options.first);
    // Neither is told again when it happened before.
    if (socket.destroyed) this.lose('the connection closed');
    else if (socket.readableEnded) this.lose('the server hung up');
  }

  /** Rejects with the reason of an abort, and else answers how it ended. */
  get ended(): Promise<SocketEnd> {
    return this.outcome.promise;
  }

  /** Throws when it cannot take it. */
  send(text: string): void {
    if (this.isOver || this.isStopping || !this.socket.writable) {
      throw new Error('The connection has ended.');
    }
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > LIVE_LIMITS.message) {
      throw new Error(`A message can have ${LIVE_LIMITS.message / 1024 / 1024} MB at most.`);
    }
    if (this.socket.writableLength > MAX_WAITING_BYTES) {
      throw new Error('The server does not read what was sent before. Try again in a moment.');
    }
    this.socket.write(frameOf('text', bytes));
  }

  /** Closes it as the protocol wants: the server may answer, for a short time. */
  stop(): void {
    if (this.isOver || this.isStopping) return;
    this.isStopping = true;
    const end: SocketEnd = { by: 'user', code: CLOSE.normal, reason: '' };
    if (!this.socket.writable) {
      this.finish(end);
      return;
    }
    this.socket.write(frameOf('close', closePayload(CLOSE.normal)));
    this.closeTimer = setTimeout(() => this.finish(end), this.times.closeMs);
  }

  private readonly abort = (): void => {
    if (!this.isOver && !this.isStopping && this.socket.writable) {
      this.socket.write(frameOf('close', closePayload(CLOSE.leaving)));
    }
    this.letGo();
    clearTimeout(this.closeTimer);
    this.outcome.reject(this.options.signal.reason as Error);
  };

  private receive(chunk: Buffer): void {
    if (this.isOver) return;
    this.unansweredPings = 0;
    this.waitForSilence();
    try {
      for (const message of this.reader.read(chunk)) {
        this.take(message);
        if (this.isOver) return;
      }
    } catch (err) {
      const code = err instanceof SocketError ? err.code : CLOSE.protocol;
      this.socket.write(frameOf('close', closePayload(code)));
      this.finish({ by: 'loss', code, reason: '', problem: errorMessage(err) });
    }
  }

  private take(message: SocketMessage): void {
    switch (message.kind) {
      case 'text':
        this.options.take(message);
        return;
      case 'binary':
        this.options.take({ kind: 'binary', bytes: message.bytes });
        return;
      case 'ping':
        // One that is not read either is not answered: the answers would pile up.
        if (this.socket.writableLength < MAX_WAITING_BYTES && !this.isStopping) {
          this.socket.write(frameOf('pong', message.bytes));
        }
        return;
      case 'pong':
        return;
      case 'close': {
        const { code, reason } = message;
        if (!this.isStopping) {
          this.socket.write(frameOf('close', closePayload(code ?? CLOSE.normal)));
        }
        this.finish({ by: this.isStopping ? 'user' : 'server', code, reason });
        return;
      }
      default:
        message satisfies never;
    }
  }

  private waitForSilence(): void {
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      if (this.unansweredPings >= 2) {
        this.lose('the server no longer answers');
        return;
      }
      this.unansweredPings += 1;
      if (!this.isStopping) this.socket.write(frameOf('ping', Buffer.alloc(0)));
      this.waitForSilence();
    }, this.times.quietMs);
  }

  private lose(why: string): void {
    if (this.isStopping) this.finish({ by: 'user', code: CLOSE.normal, reason: '' });
    else this.finish({ by: 'loss', reason: '', problem: `The connection was lost: ${why}.` });
  }

  private finish(end: SocketEnd): void {
    if (this.isOver) return;
    this.letGo();
    // Not before the last frame is on its way: whoever waits destroys the socket.
    const done = (): void => {
      clearTimeout(this.closeTimer);
      this.options.signal.removeEventListener('abort', this.abort);
      this.outcome.resolve(end);
    };
    if (!this.socket.writable) {
      done();
      return;
    }
    this.closeTimer = setTimeout(done, this.times.closeMs);
    this.socket.once('close', done);
    this.socket.end(done);
  }

  private letGo(): void {
    this.isOver = true;
    clearTimeout(this.quietTimer);
    clearTimeout(this.closeTimer);
  }
}
