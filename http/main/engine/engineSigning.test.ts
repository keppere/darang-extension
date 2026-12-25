import { createHash, createHmac } from 'node:crypto';
import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import type { HttpReply } from '@ext/http/shared/send.types';
import type { EngineOutcome } from './protocol';
import { closeServers, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

const SECRET = 'signing-key-of-32-characters-000';
const withKey = (baseUrl: string, more: object = {}) => ({
  baseUrl,
  secrets: [{ id: 's1', name: 'key', value: SECRET }],
  ...more
});

function replyOf(outcome: EngineOutcome): HttpReply {
  if (outcome.kind !== 'reply') throw new Error(`no reply: ${JSON.stringify(outcome)}`);
  return outcome.reply;
}

interface Received {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Notes every request and answers with `answer`, or repeats the `Authorization` it got. */
async function recorder(
  answer: (
    received: Received,
    response: http.ServerResponse,
    count: number
  ) => boolean | void = () => undefined
) {
  const received: Received[] = [];
  const url = await serve((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const one: Received = {
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8')
      };
      received.push(one);
      if (answer(one, response, received.length)) return;
      response.end(`got ${one.headers.authorization ?? 'nothing'}`);
    });
  });
  return { url, received };
}

const md5 = (text: string): string => createHash('md5').update(text).digest('hex');
const digestFields = (header = ''): Record<string, string> =>
  Object.fromEntries(
    [...header.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map(m => [m[1], m[2] ?? m[3]])
  );

const DIGEST: HttpAuth = { kind: 'digest', username: 'ada', password: '{{key}}' };
const CHALLENGE = 'Digest realm="r", nonce="n1", qop="auth", algorithm=MD5';

function isRightAnswer({ method, url, headers }: Received): boolean {
  const f = digestFields(headers.authorization);
  const ha1 = md5(`ada:${f.realm}:${SECRET}`);
  return (
    f.uri === url &&
    f.response === md5(`${ha1}:${f.nonce}:${f.nc}:${f.cnonce}:${f.qop}:${md5(`${method}:${url}`)}`)
  );
}

describe('Digest', () => {
  it('answers the challenge of the server, and sends the body again', async () => {
    const { url, received } = await recorder((one, response) => {
      if (one.headers.authorization) return false;
      response.writeHead(401, { 'WWW-Authenticate': ['Basic realm="r"', CHALLENGE] }).end('no');
      return true;
    });
    const reply = replyOf(
      await engine.send(
        {
          method: 'POST',
          url: `${url}/a?b=1`,
          auth: DIGEST,
          body: { kind: 'text', text: 'hello' }
        },
        withKey(url)
      )
    );
    expect(received).toHaveLength(2);
    expect(received[1].body).toBe('hello');
    expect(isRightAnswer(received[1])).toBe(true);
    expect(reply.status).toBe(200);
    expect(reply.hops.map(({ status }) => status)).toEqual([401, 200]);
    // What the server repeats of it is hidden, too.
    expect(reply.body.firstPart?.text).toBe('got ••••');
    expect(JSON.stringify(reply)).not.toContain('response=');
  });

  it('gives up on a server that refuses the answer, and tries once more for an old nonce', async () => {
    const refusing = await recorder((_, response) => {
      response.writeHead(401, { 'WWW-Authenticate': CHALLENGE }).end('still no');
      return true;
    });
    const refused = await engine.send({ url: refusing.url, auth: DIGEST }, withKey(refusing.url));
    expect(replyOf(refused).status).toBe(401);
    expect(refusing.received).toHaveLength(2);

    const stale = await recorder((_, response, count) => {
      if (count === 3) return false;
      const isStale = count === 2 ? ', stale=true' : '';
      response
        .writeHead(401, { 'WWW-Authenticate': `${CHALLENGE.replace('n1', `n${count}`)}${isStale}` })
        .end();
      return true;
    });
    const renewed = await engine.send({ url: stale.url, auth: DIGEST }, withKey(stale.url));
    expect(replyOf(renewed).status).toBe(200);
    expect(digestFields(stale.received[2].headers.authorization)).toMatchObject({
      nonce: 'n2',
      nc: '00000001'
    });
  });
});

describe('a JWT', () => {
  const JWT: HttpAuth = {
    kind: 'jwt',
    algorithm: 'HS256',
    key: '{{key}}',
    claims: '{"sub":"{{who}}"}',
    lifetimeSeconds: 60
  };
  const environment = (url: string) =>
    withKey(url, { variables: [{ id: 'v', name: 'who', value: 'ada' }] });

  it('is signed here, and hidden where a server repeats it', async () => {
    const { url, received } = await recorder((one, response) => {
      response.end(JSON.stringify({ token: one.headers.authorization?.slice(7) }));
      return true;
    });
    const reply = replyOf(await engine.send({ url, auth: JWT }, environment(url)));
    const token = received[0].headers.authorization?.replace('Bearer ', '') ?? '';
    const [header, claims, signature] = token.split('.');
    expect(createHmac('sha256', SECRET).update(`${header}.${claims}`).digest('base64url')).toBe(
      signature
    );
    const read = JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, number>;
    expect(read).toMatchObject({ sub: 'ada' });
    expect(read.exp - read.iat).toBe(60);
    expect(reply.body.firstPart?.text).toBe('{"token":"••••"}');
  });

  it('stays behind when a redirect leads elsewhere', async () => {
    const other = await recorder();
    const { url } = await recorder((_, response) => {
      response.writeHead(307, { Location: `${other.url}/next` }).end();
      return true;
    });
    const reply = replyOf(await engine.send({ url, auth: JWT }, environment(url)));
    expect(other.received[0].headers.authorization).toBeUndefined();
    expect(reply.hops[1].droppedHeaders).toContain('Authorization');
  });

  it('asks before a signature goes to an address the environment does not know', async () => {
    const { url, received } = await recorder();
    const outcome = await engine.send({ url, auth: JWT }, environment('https://api.example.com'));
    expect(outcome).toMatchObject({ kind: 'ask', ask: { secrets: ['key'] } });
    expect(received).toHaveLength(0);
  });

  it('ends with a message without the key when it cannot be signed', async () => {
    const { url, received } = await recorder();
    const auth: HttpAuth = { ...JWT, algorithm: 'RS256' };
    const outcome = await engine.send({ url, auth }, environment(url));
    expect(outcome.kind).toBe('failed');
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(received).toHaveLength(0);
  });
});

describe('AWS and OAuth 1.0', () => {
  it('sign what is sent, body included', async () => {
    const { url, received } = await recorder();
    const auth: HttpAuth = {
      kind: 'aws',
      accessKeyId: 'AKID',
      secretAccessKey: '{{key}}',
      sessionToken: '',
      region: 'eu-central-1',
      service: 's3'
    };
    const reply = replyOf(
      await engine.send(
        { method: 'PUT', url: `${url}/a b?x=1`, auth, body: { kind: 'text', text: 'data' } },
        withKey(url)
      )
    );
    const { headers, url: target } = received[0];
    expect(target).toBe('/a%20b?x=1');
    expect(headers['x-amz-content-sha256']).toBe(createHash('sha256').update('data').digest('hex'));
    expect(headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/eu-central-1\/s3\/aws4_request/
    );
    expect(headers.authorization).not.toMatch(/user-agent|accept-encoding/);
    expect(reply.hops[0].headers.find(h => h.name === 'Authorization')?.value).toBe('••••');
  });

  it('put a signature into the URL when that is asked for, and hide it there', async () => {
    const { url, received } = await recorder();
    const auth: HttpAuth = {
      kind: 'oauth1',
      signatureMethod: 'HMAC-SHA1',
      placement: 'query',
      consumerKey: 'ck',
      consumerSecret: '{{key}}',
      token: '',
      tokenSecret: ''
    };
    const reply = replyOf(await engine.send({ url: `${url}/p?a=1`, auth }, withKey(url)));
    const params = new URL(received[0].url, url).searchParams;
    expect(params.get('a')).toBe('1');
    const names = [...params.keys()].filter(name => name !== 'oauth_signature').sort();
    const encode = (text: string): string =>
      encodeURIComponent(text).replace(
        /[!'()*]/g,
        c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      );
    const normalized = names.map(name => `${name}=${encode(params.get(name) ?? '')}`).join('&');
    const base = ['GET', `${url}/p`, normalized].map(encode).join('&');
    expect(params.get('oauth_signature')).toBe(
      createHmac('sha1', `${SECRET}&`).update(base).digest('base64')
    );
    expect(reply.hops[0].url).toContain('oauth_signature=••••');

    const own = { id: 'own', name: 'Authorization', value: 'Own' };
    await engine.send({ url: `${url}/p`, auth, headers: [own] }, withKey(url));
    expect(received[1].headers.authorization).toBe('Own');
    expect(received[1].url).toContain('oauth_signature=');
  });
});
