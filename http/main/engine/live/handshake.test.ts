import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { OutgoingHeader } from '@ext/http/shared/headers';
import { plainText } from '@ext/http/shared/markedText';
import type { ReplyHead } from '../hop';
import { handshakeOf, type Handshake } from './handshake';

const header = (name: string, value: string): OutgoingHeader => ({ name, value: plainText(value) });
const sent = ({ headers }: Handshake, wanted: string): string[] =>
  headers.filter(({ name }) => name.toLowerCase() === wanted).map(({ value }) => value.text);

function answerTo(handshake: Handshake, headers: Record<string, string> = {}): ReplyHead {
  const [key] = sent(handshake, 'sec-websocket-key');
  const accept = createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  return {
    status: 101,
    statusText: '',
    httpVersion: '1.1',
    rawHeaders: [],
    headers: {
      connection: 'keep-alive, Upgrade',
      upgrade: 'WebSocket',
      'sec-websocket-accept': accept,
      ...headers
    }
  };
}

it('says itself how the connection changes, whatever the request had', () => {
  const handshake = handshakeOf([header('connection', 'close'), header('Upgrade', 'h2c')], []);
  expect(sent(handshake, 'connection')).toEqual(['Upgrade']);
  expect(sent(handshake, 'upgrade')).toEqual(['websocket']);
  expect(handshake.accept(answerTo(handshake))).toBeUndefined();
});

it('asks for the protocols of the settings and those of a header', () => {
  const handshake = handshakeOf([header('Sec-WebSocket-Protocol', 'chat, v2')], ['v2', 'graphql']);
  expect(sent(handshake, 'sec-websocket-protocol')).toEqual(['chat, v2', 'graphql']);
  expect(handshake.accept(answerTo(handshake, { 'sec-websocket-protocol': 'graphql' }))).toBe(
    'graphql'
  );
  expect(() =>
    handshake.accept(answerTo(handshake, { 'sec-websocket-protocol': 'other' }))
  ).toThrow('not asked for');
});

it('refuses an answer that does not switch the connection', () => {
  const handshake = handshakeOf([], []);
  expect(() => handshake.accept(answerTo(handshake, { connection: 'close' }))).toThrow(
    'did not switch'
  );
});
