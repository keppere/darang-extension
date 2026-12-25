import { describe, expect, it } from 'vitest';
import { closePayload, frameOf, MessageReader, SocketError, type SocketMessage } from './frames';

/** A frame as a server sends it. */
function served(first: number, payload: Buffer | string, length?: number): Buffer {
  const bytes = Buffer.from(payload);
  const size = length ?? bytes.length;
  if (size < 126) return Buffer.concat([Buffer.from([first, size]), bytes]);
  const head = size <= 0xffff ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = first;
  if (size <= 0xffff) {
    head[1] = 126;
    head.writeUInt16BE(size, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(size), 2);
  }
  return Buffer.concat([head, bytes]);
}
const TEXT = 0x81;
const readAll = (reader: MessageReader, ...chunks: Buffer[]): SocketMessage[] =>
  chunks.flatMap(chunk => [...reader.read(chunk)]);
const errorOf = (...chunks: Buffer[]): number | undefined => {
  try {
    readAll(new MessageReader(1000), ...chunks);
    return undefined;
  } catch (err) {
    return err instanceof SocketError ? err.code : undefined;
  }
};

describe('MessageReader', () => {
  it('reads messages of every length, however they are cut', () => {
    const texts = ['', 'a', 'é'.repeat(63), 'b'.repeat(126), 'c'.repeat(70_000)];
    const stream = Buffer.concat(texts.map(text => served(TEXT, text)));
    for (const step of [1, 7, 1000, stream.length]) {
      const reader = new MessageReader(100_000);
      const chunks: Buffer[] = [];
      for (let at = 0; at < stream.length; at += step) chunks.push(stream.subarray(at, at + step));
      const read = readAll(reader, ...chunks);
      expect(read.map(message => message.kind === 'text' && message.text)).toEqual(texts);
    }
  });

  it('puts the frames of a message together, with a ping between them', () => {
    const [first, second] = [Buffer.from('é').subarray(0, 1), Buffer.from('é').subarray(1)];
    const read = readAll(
      new MessageReader(100),
      served(0x01, first),
      served(0x89, 'are you there'),
      served(0x00, ''),
      served(0x80, second),
      served(0x82, 'xy')
    );
    expect(read).toEqual([
      { kind: 'ping', bytes: Buffer.from('are you there') },
      { kind: 'text', text: 'é', size: 2 },
      { kind: 'binary', bytes: Buffer.from('xy') }
    ]);
  });

  it('reads why the server closes', () => {
    expect(readAll(new MessageReader(9), served(0x88, closePayload(4001, 'bye')))).toEqual([
      { kind: 'close', code: 4001, reason: 'bye' }
    ]);
    expect(readAll(new MessageReader(9), served(0x88, ''))).toEqual([
      { kind: 'close', reason: '' }
    ]);
  });

  it.each([
    ['a masked frame', [frameOf('text', Buffer.from('a'))], 1002],
    ['a compressed frame', [served(0xc1, 'a')], 1002],
    ['an unknown frame', [served(0x83, 'a')], 1002],
    ['a ping in parts', [served(0x09, 'a')], 1002],
    ['a long ping', [served(0x89, 'a'.repeat(126))], 1002],
    ['a continuation of nothing', [served(0x80, 'a')], 1002],
    ['a message within another', [served(0x01, 'a'), served(TEXT, 'b')], 1002],
    ['a continuation of nothing, before it arrives', [served(0x80, '', 900)], 1002],
    ['half a close code', [served(0x88, 'a')], 1002],
    ['a close code nobody may send', [served(0x88, closePayload(1006))], 1002],
    ['text that is no UTF-8', [served(TEXT, Buffer.from([0xff]))], 1007],
    ['a message that is too long, before it arrives', [served(TEXT, '', 1001)], 1009],
    [
      'parts that are too long together',
      [served(0x01, 'a'.repeat(600)), served(0x80, 'a'.repeat(600))],
      1009
    ],
    [
      'a length beyond every number',
      [Buffer.from([TEXT, 127, 255, 255, 255, 255, 255, 255, 255, 255])],
      1002
    ]
  ])('refuses %s', (_, chunks, code) => {
    expect(errorOf(...chunks)).toBe(code);
  });
});

describe('frameOf', () => {
  it.each([0, 125, 126, 65_535, 65_536])('masks a message of %i bytes', size => {
    const payload = Buffer.alloc(size, 'q');
    const frame = frameOf('text', payload);
    const start = size < 126 ? 6 : size <= 0xffff ? 8 : 14;
    expect(frame.length).toBe(start + size);
    expect(frame[1] & 0x80).toBe(0x80);
    const mask = frame.subarray(start - 4, start);
    const sent = frame.subarray(start).map((byte, index) => byte ^ mask[index & 3]);
    expect(Buffer.compare(sent, payload)).toBe(0);
  });

  it('cuts a reason that is too long at a whole character', () => {
    const payload = closePayload(1000, 'é'.repeat(100));
    expect(payload.length).toBeLessThanOrEqual(125);
    expect(payload.subarray(2).toString('utf8')).toBe('é'.repeat(61));
  });
});
