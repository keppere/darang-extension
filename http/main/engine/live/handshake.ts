import { createHash, randomBytes } from 'node:crypto';
import type { OutgoingHeader } from '@ext/http/shared/headers';
import { plainText } from '@ext/http/shared/markedText';
import { ExplainedError } from '../connectionErrors';
import type { ReplyHead } from '../hop';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** What only the handshake may say of itself. */
const OWN_HEADER = /^(?:connection|upgrade|sec-websocket-(?:key|version|accept|extensions))$/i;
const PROTOCOL_HEADER = 'sec-websocket-protocol';

const listOf = (value: string): string[] =>
  value
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);

export interface Handshake {
  headers: OutgoingHeader[];
  /** The protocol the server chose. Throws when its answer is not one to this handshake. */
  accept(head: ReplyHead): string | undefined;
}

/** The headers that ask for a WebSocket, added to those of a request. */
export function handshakeOf(
  headers: readonly OutgoingHeader[],
  protocols: readonly string[]
): Handshake {
  const key = randomBytes(16).toString('base64');
  const isProtocol = ({ name }: OutgoingHeader): boolean => name.toLowerCase() === PROTOCOL_HEADER;
  // Those the user wrote as a header are asked for too, and the header stays as it is: it can hold a secret.
  const inHeader = headers.filter(isProtocol).flatMap(({ value }) => listOf(value.text));
  const others = protocols.filter(protocol => !inHeader.includes(protocol));
  const asked = [...inHeader, ...others];
  const own: [string, string][] = [
    ['Connection', 'Upgrade'],
    ['Upgrade', 'websocket'],
    ['Sec-WebSocket-Version', '13'],
    ['Sec-WebSocket-Key', key]
  ];
  if (others.length > 0) own.push(['Sec-WebSocket-Protocol', others.join(', ')]);
  return {
    headers: [
      ...headers.filter(({ name }) => !OWN_HEADER.test(name)),
      ...own.map(([name, value]) => ({ name, value: plainText(value) }))
    ],
    accept({ headers: answered }) {
      const switches = listOf(answered.connection?.toLowerCase() ?? '').includes('upgrade');
      if (!switches || answered.upgrade?.trim().toLowerCase() !== 'websocket') {
        throw new ExplainedError('The server did not switch to a WebSocket.');
      }
      const expected = createHash('sha1')
        .update(key + GUID)
        .digest('base64');
      if (answered['sec-websocket-accept']?.trim() !== expected) {
        throw new ExplainedError('The server did not answer the WebSocket handshake as it should.');
      }
      if (answered['sec-websocket-extensions']?.trim()) {
        throw new ExplainedError('The server uses a WebSocket extension that was not asked for.');
      }
      const chosen = answered[PROTOCOL_HEADER]?.trim();
      if (chosen && !asked.includes(chosen)) {
        throw new ExplainedError('The server chose a WebSocket protocol that was not asked for.');
      }
      return chosen || undefined;
    }
  };
}
