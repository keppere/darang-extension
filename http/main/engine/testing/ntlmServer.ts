import { createHmac, randomBytes } from 'node:crypto';
import type http from 'node:http';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import { md4 } from '@ext/http/main/signing/md4';

const PASSWORD = 'pass-word-of-ada';
/** The only account of the server. */
export const NTLM: HttpAuth = {
  kind: 'ntlm',
  username: 'ada',
  password: '{{password}}',
  domain: 'EXAMPLE'
};
export const NTLM_SECRETS = [{ id: 's', name: 'password', value: PASSWORD }];

const utf16 = (text: string): Buffer => Buffer.from(text, 'utf16le');

function challengeMessage(serverChallenge: Buffer): string {
  const name = utf16('EXAMPLE');
  const pair = (id: number, value: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(id, 0);
    head.writeUInt16LE(value.length, 2);
    return Buffer.concat([head, value]);
  };
  const info = Buffer.concat([pair(2, name), pair(0, Buffer.alloc(0))]);
  const head = Buffer.alloc(48);
  head.write('NTLMSSP\0', 'latin1');
  head.writeUInt32LE(2, 8);
  for (const [at, length, offset] of [
    [12, name.length, 48],
    [40, info.length, 48 + name.length]
  ]) {
    head.writeUInt16LE(length, at);
    head.writeUInt16LE(length, at + 2);
    head.writeUInt32LE(offset, at + 4);
  }
  // Unicode, NTLM, extended session security, target information.
  head.writeUInt32LE(0x00890201, 20);
  serverChallenge.copy(head, 24);
  return Buffer.concat([head, name, info]).toString('base64');
}

/** Whether an authenticate message proves the password, worked out from its fields. */
function isRight(message: Buffer, serverChallenge: Buffer): boolean {
  const field = (at: number): Buffer => {
    const offset = message.readUInt32LE(at + 4);
    return message.subarray(offset, offset + message.readUInt16LE(at));
  };
  const [response, domain, user] = [20, 28, 36].map(field);
  const hmac = (key: Buffer, ...parts: Buffer[]): Buffer =>
    createHmac('md5', key).update(Buffer.concat(parts)).digest();
  const key = hmac(
    md4(utf16(PASSWORD)),
    utf16(user.toString('utf16le').toUpperCase()),
    Buffer.from(domain)
  );
  return (
    user.equals(utf16('ada')) &&
    domain.equals(utf16('EXAMPLE')) &&
    response.subarray(0, 16).equals(hmac(key, serverChallenge, response.subarray(16)))
  );
}

interface Seen {
  method: string;
  step: 'none' | 'negotiate' | 'authenticate';
  body: string;
  connection: object;
}

/** A server that signs a connection in, and forgets what was said on another. */
export function ntlmListener(options: { closes?: boolean; landing?: string } = {}): {
  listener: http.RequestListener;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const challenges = new WeakMap<object, Buffer>();
  const answer = (request: http.IncomingMessage, response: http.ServerResponse, body: string) => {
    const [, base64 = ''] = /^NTLM (.+)$/.exec(request.headers.authorization ?? '') ?? [];
    const message = Buffer.from(base64, 'base64');
    const type = message.length > 12 ? message.readUInt32LE(8) : 0;
    const step = type === 1 ? 'negotiate' : type === 3 ? 'authenticate' : 'none';
    seen.push({ method: request.method ?? '', step, body, connection: request.socket });
    const refuse = (challenge: string) => {
      response.writeHead(401, {
        'WWW-Authenticate': challenge,
        ...(options.closes ? { Connection: 'close' } : {})
      });
      response.end('x'.repeat(100_000));
    };
    if (step === 'negotiate') {
      const challenge = randomBytes(8);
      challenges.set(request.socket, challenge);
      refuse(`NTLM ${challengeMessage(challenge)}`);
      return;
    }
    const given = challenges.get(request.socket);
    if (step !== 'authenticate' || !given || !isRight(message, given)) return refuse('NTLM');
    if (options.landing && request.url !== options.landing) {
      response.writeHead(302, { Location: options.landing }).end();
      return;
    }
    response.end(`hello ada, ${request.headers.authorization}`);
  };
  const listener: http.RequestListener = (request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => answer(request, response, Buffer.concat(chunks).toString()));
  };
  return { listener, seen };
}
