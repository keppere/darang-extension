import { randomBytes } from 'node:crypto';
import { isUtf8 } from 'node:buffer';

/** The frames of RFC 6455, as a client reads and writes them. No extension is offered, so none may be used. */

const OPCODES = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;
const MAX_CONTROL_BYTES = 125;

export const CLOSE = {
  normal: 1000,
  leaving: 1001,
  protocol: 1002,
  badText: 1007,
  tooBig: 1009
} as const;

export type SocketMessage =
  | { kind: 'text'; text: string; size: number }
  | { kind: 'binary' | 'ping' | 'pong'; bytes: Buffer }
  | { kind: 'close'; code?: number; reason: string };

/** The server broke the protocol. `code` is what it is told. */
export class SocketError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message);
  }
}

/** Codes a side may send. The others stand for a connection that ended without one. */
const isSentCode = (code: number): boolean =>
  (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
  (code >= 3000 && code <= 4999);

/** Bytes that wait to be read, without copying all of them at each arrival. */
class ByteQueue {
  private chunks: Buffer[] = [];
  length = 0;

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
  }

  /** The first `count` bytes, which stay. */
  peek(count: number): Buffer {
    if (this.chunks.length > 1 && this.chunks[0].length < count) {
      this.chunks = [Buffer.concat(this.chunks)];
    }
    return this.chunks[0].subarray(0, count);
  }

  take(count: number): Buffer {
    const parts: Buffer[] = [];
    let missing = count;
    let used = 0;
    while (missing > 0) {
      const chunk = this.chunks[used];
      const part = chunk.subarray(0, missing);
      parts.push(part);
      missing -= part.length;
      if (part.length === chunk.length) used += 1;
      else this.chunks[used] = chunk.subarray(part.length);
    }
    this.chunks.splice(0, used);
    this.length -= count;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, count);
  }
}

interface FrameHead {
  opcode: number;
  isLast: boolean;
  /** Of the head itself. */
  headBytes: number;
  size: number;
}

/** Puts what arrives together to messages. */
export class MessageReader {
  private readonly queue = new ByteQueue();
  private head: FrameHead | undefined;
  /** The message whose frames are arriving. */
  private open: { opcode: number; parts: Buffer[]; size: number } | undefined;

  constructor(private readonly maxBytes: number) {}

  /** The messages that `chunk` completes. Throws a `SocketError`, and is of no use after that. */
  *read(chunk: Buffer): Generator<SocketMessage> {
    this.queue.push(chunk);
    for (;;) {
      if (!this.head) {
        this.head = this.readHead();
        if (!this.head) return;
        this.queue.take(this.head.headBytes);
      }
      if (this.queue.length < this.head.size) return;
      const { opcode, isLast, size } = this.head;
      this.head = undefined;
      const message = this.take(opcode, isLast, this.queue.take(size));
      if (message) yield message;
    }
  }

  /** `undefined` while it has not arrived. */
  private readHead(): FrameHead | undefined {
    if (this.queue.length < 2) return undefined;
    const [first, second] = this.queue.peek(2);
    const opcode = first & 0x0f;
    const isLast = (first & 0x80) !== 0;
    if ((first & 0x70) !== 0) throw broken('a frame uses an extension that was not agreed on');
    if (!Object.values<number>(OPCODES).includes(opcode)) throw broken(`unknown frame ${opcode}`);
    if ((second & 0x80) !== 0) throw broken('a frame of the server is masked');
    if (opcode === OPCODES.continuation && !this.open) throw broken('a frame continues no message');
    if ((opcode === OPCODES.text || opcode === OPCODES.binary) && this.open) {
      throw broken('a message starts within another');
    }
    const length = second & 0x7f;
    const isControl = opcode >= OPCODES.close;
    if (isControl && (!isLast || length > MAX_CONTROL_BYTES))
      throw broken('a control frame is too long');
    const headBytes = length === 126 ? 4 : length === 127 ? 10 : 2;
    if (this.queue.length < headBytes) return undefined;
    const bytes = this.queue.peek(headBytes);
    if (length === 127 && bytes[2] >= 0x80) throw broken('a length is not a number');
    const size =
      length === 126
        ? bytes.readUInt16BE(2)
        : length === 127
          ? Number(bytes.readBigUInt64BE(2))
          : length;
    // Before it arrives: what would not be taken is not waited for.
    if (!isControl && (this.open?.size ?? 0) + size > this.maxBytes) {
      throw new SocketError(CLOSE.tooBig, `a message is larger than ${this.maxBytes} bytes`);
    }
    return { opcode, isLast, headBytes, size };
  }

  private take(opcode: number, isLast: boolean, bytes: Buffer): SocketMessage | undefined {
    if (opcode === OPCODES.ping) return { kind: 'ping', bytes };
    if (opcode === OPCODES.pong) return { kind: 'pong', bytes };
    if (opcode === OPCODES.close) return closeOf(bytes);
    // Its head was only taken with a message open for a continuation, and without one for the others.
    this.open ??= { opcode, parts: [], size: 0 };
    // An endless message of empty frames would grow without its size telling.
    if (bytes.length > 0) this.open.parts.push(bytes);
    this.open.size += bytes.length;
    if (!isLast) return undefined;
    const { opcode: kind, parts, size } = this.open;
    this.open = undefined;
    const whole = parts.length === 1 ? parts[0] : Buffer.concat(parts, size);
    if (kind === OPCODES.binary) return { kind: 'binary', bytes: whole };
    return { kind: 'text', text: textOf(whole), size };
  }
}

const broken = (what: string): SocketError =>
  new SocketError(CLOSE.protocol, `The server broke the WebSocket protocol: ${what}.`);

function textOf(bytes: Buffer): string {
  if (!isUtf8(bytes))
    throw new SocketError(CLOSE.badText, 'The server sent text that is not UTF-8.');
  return bytes.toString('utf8');
}

function closeOf(bytes: Buffer): SocketMessage {
  if (bytes.length === 0) return { kind: 'close', reason: '' };
  if (bytes.length === 1) throw broken('a close has half a code');
  const code = bytes.readUInt16BE(0);
  if (!isSentCode(code)) throw broken(`it closed with the code ${code}`);
  return { kind: 'close', code, reason: textOf(bytes.subarray(2)) };
}

/** One whole message as a frame. A client masks each with bytes nobody can guess. */
export function frameOf(
  kind: 'text' | 'binary' | 'close' | 'ping' | 'pong',
  payload: Buffer
): Buffer {
  const size = payload.length;
  const lengthBytes = size < 126 ? 0 : size <= 0xffff ? 2 : 8;
  const frame = Buffer.allocUnsafe(2 + lengthBytes + 4 + size);
  frame[0] = 0x80 | OPCODES[kind];
  frame[1] = 0x80 | (lengthBytes === 0 ? size : lengthBytes === 2 ? 126 : 127);
  if (lengthBytes === 2) frame.writeUInt16BE(size, 2);
  if (lengthBytes === 8) frame.writeBigUInt64BE(BigInt(size), 2);
  const mask = randomBytes(4);
  const start = 2 + lengthBytes + 4;
  mask.copy(frame, start - 4);
  for (let index = 0; index < size; index += 1)
    frame[start + index] = payload[index] ^ mask[index & 3];
  return frame;
}

/** The payload of a close: its code, and as much of the reason as fits. */
export function closePayload(code: number, reason = ''): Buffer {
  const text = Buffer.from(reason, 'utf8');
  let end = Math.min(text.length, MAX_CONTROL_BYTES - 2);
  // Not within a character.
  while (end > 0 && end < text.length && (text[end] & 0xc0) === 0x80) end -= 1;
  const payload = Buffer.alloc(2 + end);
  payload.writeUInt16BE(code, 0);
  text.copy(payload, 2, 0, end);
  return payload;
}
