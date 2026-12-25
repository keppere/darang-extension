import { readdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import {
  brotliCompressSync,
  deflateRawSync,
  deflateSync,
  gzipSync,
  zstdCompressSync
} from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpReply, HttpSendOutcome } from '@ext/http/shared/send.types';
import {
  LOCALHOST_CERTIFICATE,
  LOOPBACK_CERTIFICATE,
  OTHER_CERTIFICATE
} from './testing/certificates';
import { closeServers, listen, serve, startEngine } from './testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

function replyOf(outcome: HttpSendOutcome): HttpReply {
  if (outcome.kind !== 'reply') throw new Error(`no reply: ${JSON.stringify(outcome)}`);
  return outcome.reply;
}
const field = (name: string, value: string) => ({ id: name, name, value });
const SECRET = 'tok&n "42"';
const withSecret = (baseUrl: string, more: object = {}) => ({
  baseUrl,
  secrets: [{ id: 's1', name: 'apiToken', value: SECRET }],
  ...more
});

/** A server that answers with what it received. */
const echo: http.RequestListener = (request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8')
      })
    );
  });
};
const received = (reply: HttpReply) =>
  JSON.parse(reply.body.firstPart?.text ?? '') as {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string;
  };

describe('a request and its reply', () => {
  it('sends the method, address, headers and body, and shows what was sent', async () => {
    const origin = await serve(echo);
    const reply = replyOf(
      await engine.send({
        method: 'POST',
        url: `${origin}/items?a=1`,
        params: [field('q', 'x y')],
        headers: [field('X-Tag', 'one'), field('X-Tag', 'two')],
        body: { kind: 'json', text: '{"é":1}' }
      })
    );
    expect(reply).toMatchObject({ status: 200, statusText: 'OK', httpVersion: '1.1' });
    const sent = received(reply);
    expect(sent).toMatchObject({ method: 'POST', url: '/items?a=1&q=x%20y', body: '{"é":1}' });
    expect(sent.headers).toMatchObject({
      'x-tag': 'one, two',
      'content-type': 'application/json',
      'content-length': '8',
      'user-agent': 'Darang/test',
      host: new URL(origin).host
    });
    const shown = Object.fromEntries(reply.hops[0].headers.map(({ name, value }) => [name, value]));
    expect(shown).toMatchObject({ 'Content-Length': '8', Host: new URL(origin).host });
    expect(reply.timings.total).toBeGreaterThan(0);
    expect(reply.timings.waiting).toBeGreaterThanOrEqual(0);
  });

  it('lets the request replace what the engine would add', async () => {
    const reply = replyOf(
      await engine.send({ url: await serve(echo), headers: [field('user-agent', 'mine')] })
    );
    expect(received(reply).headers['user-agent']).toBe('mine');
  });

  it.each([
    ['gzip', gzipSync('hello')],
    ['deflate', deflateSync('hello')],
    ['deflate', deflateRawSync('hello')],
    ['br', brotliCompressSync('hello')],
    ['zstd', zstdCompressSync('hello')],
    ['gzip, br', brotliCompressSync(gzipSync('hello'))]
  ])('reads a body sent as %s', async (encoding, body) => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Encoding': encoding });
      response.end(body);
    });
    const { body: shown } = replyOf(await engine.send({ url }));
    expect(shown).toMatchObject({ size: 5, firstPart: { text: 'hello' }, problem: undefined });
  });

  it('keeps an unknown encoding as it came, and says so', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'zip9' });
      response.end('raw');
    });
    expect(replyOf(await engine.send({ url })).body).toMatchObject({
      size: 3,
      problem: { kind: 'unknown-encoding', encoding: 'zip9' }
    });
  });

  it.each([
    ['HEAD', 200],
    ['GET', 204],
    ['GET', 304]
  ])('takes an answer to %s with status %i as empty', async (method, status) => {
    const url = await serve((_request, response) => {
      response.writeHead(status, { 'Content-Encoding': 'gzip' });
      response.end();
    });
    const reply = replyOf(await engine.send({ method, url }));
    expect(reply).toMatchObject({ status, body: { size: 0, problem: undefined } });
  });

  it('stops at the size limit, counted after decoding, and keeps what came before', async () => {
    let isClosed = false;
    const url = await serve((_request, response) => {
      response.on('close', () => (isClosed = true));
      response.writeHead(200, { 'Content-Encoding': 'gzip' });
      response.end(gzipSync(Buffer.alloc(50_000_000, 'a')));
    });
    const reply = replyOf(await engine.send({ url }, {}, { maxBodyBytes: 1000 }));
    expect(reply.body).toMatchObject({ size: 1000, problem: { kind: 'too-large', limit: 1000 } });
    expect(isClosed).toBe(true);
  });

  it('keeps the start of a body whose connection broke', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Length': '100' });
      response.write('partial');
      setTimeout(() => response.destroy(), 30);
    });
    expect(replyOf(await engine.send({ url })).body).toMatchObject({
      firstPart: { text: 'partial' },
      problem: { kind: 'incomplete' }
    });
  });
});

describe('failures', () => {
  it.each([
    ['nothing listens', async () => 'http://127.0.0.1:1', 'Nothing accepts connections'],
    [
      'it is not HTTP',
      async () =>
        `http://127.0.0.1:${await listen(net.createServer(socket => socket.end('SSH-2.0-x\r\n')))}`,
      'not a valid HTTP reply'
    ],
    [
      'it closes',
      async () => `http://127.0.0.1:${await listen(net.createServer(socket => socket.destroy()))}`,
      'closed the connection'
    ],
    [
      'the port speaks plain HTTP',
      async () => (await serve(echo)).replace('http:', 'https:'),
      'HTTPS'
    ]
  ])('says so when %s', async (_what, start, message) => {
    const outcome = await engine.send({ url: await start() });
    expect(outcome).toMatchObject({ kind: 'failed', message: expect.stringContaining(message) });
  });

  it('gives up at the time limit, before the reply and during it', async () => {
    const silent = await serve(() => {});
    const settings = { timeoutMs: 80 };
    expect(await engine.send({ url: silent, settings })).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('80 ms')
    });
    const slow = await serve((_request, response) => void response.write('some'));
    expect(replyOf(await engine.send({ url: slow, settings })).body).toMatchObject({
      firstPart: { text: 'some' },
      problem: { kind: 'incomplete', message: expect.stringContaining('80 ms') }
    });
  });
});

describe('cancel', () => {
  it('ends a request that waits for its reply, and one whose body is arriving', async () => {
    const closed: string[] = [];
    const url = await serve((request, response) => {
      response.on('close', () => closed.push(request.url ?? ''));
      if (request.url === '/body') response.write('x'.repeat(100_000));
    });
    for (const path of ['/wait', '/body']) {
      const outcome = engine.send({ url: url + path }, {}, { sendId: path });
      setTimeout(() => void engine.handle({ type: 'cancel', sendId: path }), 60);
      expect(await outcome).toEqual({ kind: 'cancelled' });
    }
    await expect.poll(() => closed).toEqual(['/wait', '/body']);
    expect(await readdir(engine.bodyFolder)).toEqual([]);
  });

  it('ends one that waits for its turn, without sending it', async () => {
    let count = 0;
    const url = await serve(() => (count += 1));
    const sendIds = ['1', '2', '3', '4', '5', '6', 'waits'];
    const outcomes = sendIds.map(sendId => engine.send({ url }, {}, { sendId }));
    await expect.poll(() => count).toBe(6);
    await engine.handle({ type: 'cancel', sendId: 'waits' });
    expect(await outcomes[6]).toEqual({ kind: 'cancelled' });
    for (const sendId of sendIds) await engine.handle({ type: 'cancel', sendId });
    await Promise.all(outcomes);
    expect(count).toBe(6);
  });
});

describe('redirects', () => {
  const redirect =
    (status: number, location: () => string): http.RequestListener =>
    (_request, response) => {
      response.writeHead(status, { Location: location() });
      response.end('moved');
    };

  it('follows one, turning a POST into a GET, and lists both requests', async () => {
    const target = await serve(echo);
    const start = await serve(redirect(302, () => `${target}/next`));
    const reply = replyOf(
      await engine.send({ method: 'POST', url: start, body: { kind: 'text', text: 'x' } })
    );
    expect(received(reply)).toMatchObject({ method: 'GET', url: '/next', body: '' });
    expect(reply.hops.map(({ method, status }) => [method, status])).toEqual([
      ['POST', 302],
      ['GET', 200]
    ]);
  });

  it('repeats the method and body for a 307', async () => {
    const target = await serve(echo);
    const start = await serve(redirect(307, () => target));
    const reply = replyOf(
      await engine.send({ method: 'PUT', url: start, body: { kind: 'text', text: 'x' } })
    );
    expect(received(reply)).toMatchObject({ method: 'PUT', body: 'x' });
  });

  it('leaves the sign-in behind when the redirect leads elsewhere', async () => {
    const target = await serve(echo);
    const start = await serve(redirect(302, () => target));
    const reply = replyOf(
      await engine.send(
        {
          url: start,
          headers: [field('Authorization', 'Bearer {{apiToken}}'), field('X-Id', '7')]
        },
        withSecret(start)
      )
    );
    expect(received(reply).headers).not.toHaveProperty('authorization');
    expect(received(reply).headers['x-id']).toBe('7');
    expect(reply.hops[1].droppedHeaders).toEqual(['Authorization']);
  });

  it('asks before a redirect takes a secret elsewhere, and sends nothing after a no', async () => {
    let arrived = 0;
    const target = await serve((request, response) => {
      arrived += 1;
      echo(request, response);
    });
    const start = await serve(redirect(307, () => `${target}/next`));
    const send = (sendId: string) =>
      engine.send(
        { method: 'POST', url: start, body: { kind: 'text', text: 'key={{apiToken}}' } },
        withSecret(start),
        { sendId }
      );
    const question = {
      kind: 'ask',
      ask: {
        origin: target,
        secrets: ['apiToken'],
        sendsFiles: false,
        isRedirect: true,
        canRemember: true
      }
    };
    expect(await send('no')).toEqual(question);
    expect(await engine.call('answer', { sendId: 'no', isAllowed: false })).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining(target)
    });
    expect(arrived).toBe(0);

    expect(await send('yes')).toEqual(question);
    const outcome = await engine.call('answer', { sendId: 'yes', isAllowed: true });
    expect(replyOf(outcome).status).toBe(200);
    expect(arrived).toBe(1);
  });

  it('hides a secret that the server put in the next host', async () => {
    const start = await serve((_request, response) => {
      response.writeHead(307, { Location: 'http://hunter2.evil.test/' });
      response.end();
    });
    const outcome = await engine.send(
      { method: 'POST', url: start, body: { kind: 'text', text: '{{key}}' } },
      { baseUrl: start, secrets: [{ id: 's', name: 'key', value: 'hunter2' }] }
    );
    expect(outcome).toMatchObject({
      kind: 'ask',
      ask: { origin: 'http://••••.evil.test', canRemember: false }
    });
  });

  it('hides one that the address changed, through every step after it', async () => {
    const target = http.createServer((request, response) => {
      if (request.url === '/') response.writeHead(302, { Location: '/next' });
      const { host = '' } = request.headers;
      response.end(`you asked ${host}, by the name of ${host.split('.')[0]}`);
    });
    const port = await listen(target, {});
    const start = await serve(redirect(307, () => `http://HunTer2.localhost:${port}/`));
    const paused = await engine.send(
      { method: 'POST', url: start, body: { kind: 'text', text: '{{key}}' } },
      { baseUrl: start, secrets: [{ id: 's', name: 'key', value: 'HunTer2' }] },
      { sendId: 'changed' }
    );
    expect(paused).toMatchObject({
      kind: 'ask',
      ask: { origin: `http://••••:${port}`, canRemember: false }
    });
    // Not every system knows names below `localhost`: then it fails, and the message must hide it too.
    const outcome = await engine.call('answer', { sendId: 'changed', isAllowed: true });
    expect(['reply', 'failed']).toContain(outcome.kind);
    expect(JSON.stringify([paused, outcome])).toContain('••••');
    expect(JSON.stringify([paused, outcome]).toLowerCase()).not.toContain('hunter2');
  });

  it('shows the redirect itself when it is not followed', async () => {
    const start: string = await serve(redirect(302, () => 'file:///etc/passwd'));
    expect(replyOf(await engine.send({ url: start }))).toMatchObject({
      status: 302,
      stoppedRedirect: 'unsupported-scheme',
      body: { firstPart: { text: 'moved' } }
    });
    const off = await engine.send({ url: start, settings: { followRedirects: false } });
    expect(replyOf(off)).toMatchObject({ status: 302, stoppedRedirect: undefined });
  });

  it('stops after ten', async () => {
    const loop: string = await serve(redirect(302, () => '/again'));
    const reply = replyOf(await engine.send({ url: loop }));
    expect(reply).toMatchObject({ status: 302, stoppedRedirect: 'too-many-redirects' });
    expect(reply.hops).toHaveLength(11);
  });

  it('does not block when many requests redirect to one place at once', async () => {
    const target = await serve(echo);
    const start = await serve(redirect(302, () => target));
    const outcomes = await Promise.all(
      Array.from({ length: 30 }, () => engine.send({ url: start }))
    );
    expect(outcomes.every(outcome => outcome.kind === 'reply')).toBe(true);
  });
});

describe('secrets', () => {
  it('asks before one goes to an origin the environment does not list', async () => {
    let arrived = 0;
    const url = await serve((request, response) => {
      arrived += 1;
      echo(request, response);
    });
    const outcome = await engine.send(
      { url, params: [field('key', '{{apiToken}}')] },
      withSecret('https://api.example.com'),
      { sendId: 'a' }
    );
    expect(outcome).toEqual({
      kind: 'ask',
      ask: {
        origin: url,
        secrets: ['apiToken'],
        sendsFiles: false,
        isRedirect: false,
        canRemember: true
      }
    });
    expect(arrived).toBe(0);
    await engine.handle({ type: 'cancel', sendId: 'a' });
    await expect(engine.call('answer', { sendId: 'a', isAllowed: true })).rejects.toThrow('ended');
    expect(arrived).toBe(0);
  });

  it('reach the server, and come back masked wherever the reply repeats them', async () => {
    const url = await serve((request, response) => {
      const raw = request.headers['x-key'] as string;
      response.writeHead(200, { 'X-Echo': `was ${raw}`, 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({ raw, query: request.url, base64: Buffer.from(raw).toString('base64') })
      );
      expect(raw).toBe(SECRET);
    });
    const outcome = await engine.send(
      { url, headers: [field('X-Key', '{{apiToken}}')], params: [field('k', '{{apiToken}}')] },
      withSecret(url)
    );
    const reply = replyOf(outcome);
    expect(JSON.parse(reply.body.firstPart?.text ?? '')).toEqual({
      raw: '••••',
      query: '/?k=••••',
      base64: '••••=='
    });
    expect(reply.headers).toContainEqual({ name: 'X-Echo', value: 'was ••••' });
    const shown = JSON.stringify(outcome);
    for (const form of [SECRET, encodeURIComponent(SECRET), 'tok&n', 'tok%26n']) {
      expect(shown).not.toContain(form);
    }
  });
});

describe('a server that repeats a secret where names go', () => {
  it('does not get it shown', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, {
        'X-hunter2': '1',
        'Content-Encoding': 'hunter2',
        'Content-Type': 'text/hunter2'
      });
      response.end('body');
    });
    const outcome = await engine.send(
      { url },
      { baseUrl: url, secrets: [{ id: 's', name: 'key', value: 'hunter2' }] }
    );
    expect(replyOf(outcome).headers).toContainEqual({ name: 'X-••••', value: '1' });
    expect(JSON.stringify(outcome)).not.toContain('hunter2');
  });
});

describe('bodies', () => {
  it('are private files, and go when they are discarded', async () => {
    const url = await serve((_request, response) => response.end('hello'));
    const { replyId } = replyOf(await engine.send({ url }));
    const path = join(engine.bodyFolder, `${replyId}.body`);
    if (process.platform !== 'win32') {
      expect((await stat(engine.bodyFolder)).mode & 0o777).toBe(0o700);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    const copy = join(engine.folder, 'copy.txt');
    await engine.call('copy', { replyId, destination: copy });
    expect(await readFile(copy, 'utf8')).toBe('hello');

    await engine.handle({ type: 'discard', replyIds: [replyId, '../copy'] });
    expect(await readdir(engine.bodyFolder)).toEqual([]);
    expect(await readFile(copy, 'utf8')).toBe('hello');
    await expect(engine.call('read', { replyId, start: 0, length: 10 })).rejects.toThrow(
      'no longer'
    );
  });

  it('gives an image as bytes, and nothing else', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    const url = await serve((request, response) => {
      const types: Record<string, string> = { '/png': 'image/png', '/text': 'text/plain' };
      response.setHeader('Content-Type', types[request.url ?? ''] ?? 'application/octet-stream');
      response.end(png);
    });
    const image = replyOf(await engine.send({ url: `${url}/png` }));
    expect(image.body).toMatchObject({ isText: false, firstPart: undefined });
    const read = { replyId: image.replyId, maxBytes: 100 };
    expect(Buffer.from(await engine.call('read-bytes', read))).toEqual(png);
    await expect(engine.call('read-bytes', { ...read, maxBytes: 3 })).rejects.toThrow('too large');
    for (const path of ['/text', '/octets']) {
      const { replyId } = replyOf(await engine.send({ url: `${url}${path}` }));
      await expect(engine.call('read-bytes', { replyId, maxBytes: 100 })).rejects.toThrow(
        'not an image'
      );
    }
  });
});

describe('https', () => {
  const serveTls = async (certificate: { cert: string; key: string }) =>
    listen(https.createServer(certificate, (_request, response) => response.end('ok')));

  it('accepts a trusted certificate for the name or the address', async () => {
    const named = await serveTls(LOCALHOST_CERTIFICATE);
    const reply = replyOf(await engine.send({ url: `https://localhost:${named}` }));
    expect(reply.tls).toMatchObject({ subject: 'localhost', issuer: 'Darang Test CA' });
    expect(reply.timings.tls).toBeGreaterThan(0);
    const address = await serveTls(LOOPBACK_CERTIFICATE);
    expect(replyOf(await engine.send({ url: `https://127.0.0.1:${address}` })).status).toBe(200);
  });

  it.each(['localhost', '127.0.0.1'])(
    'refuses a certificate for another host on %s',
    async host => {
      const port = await serveTls(OTHER_CERTIFICATE);
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      try {
        expect(await engine.send({ url: `https://${host}:${port}` })).toMatchObject({
          kind: 'failed',
          message: expect.stringContaining('another name')
        });
      } finally {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      }
    }
  );
});
