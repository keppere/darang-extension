import http from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { HttpCheck } from '@ext/http/shared/collection.types';
import { plainText, secretText } from '@ext/http/shared/markedText';
import { closeServers, listen, serve, startEngine } from '../testing/engineHarness';

let engine: Awaited<ReturnType<typeof startEngine>>;
beforeEach(async () => {
  engine = await startEngine();
});
afterEach(async () => {
  closeServers();
  await engine.stop();
});

const SECRET = 'sk-live-4711';
const secrets = [{ id: 's1', name: 'key', value: SECRET }];
const socket = { protocols: [] };

/** A WebSocket server, with what each of its connections does. */
async function serveSocket(
  onOpen: (socket: WebSocket, request: http.IncomingMessage) => void,
  options: ConstructorParameters<typeof WebSocketServer>[0] = {}
): Promise<string> {
  const server = http.createServer((_request, response) =>
    response.writeHead(404).end('no socket')
  );
  const sockets = new WebSocketServer({ ...options, server });
  sockets.on('connection', onOpen);
  return `ws://127.0.0.1:${await listen(server)}`;
}

/** Waits until the log of a send has an entry with this text, and answers with all it shows. */
const logWith = (liveId: string, text: string) =>
  vi.waitFor(async () => {
    const { entries } = await engine.call('live-read', { liveId, from: 0 });
    expect(entries.map(({ preview }) => preview)).toContain(text);
    return entries;
  });
const stop = (liveId: string) => engine.handle({ type: 'live-stop', liveId });
const say = (liveId: string, text: string) =>
  engine.call('live-send', {
    liveId,
    message: plainText(text),
    secrets: [],
    allowedSecrets: []
  });
function replyOf(outcome: Awaited<ReturnType<typeof engine.send>>) {
  if (outcome.kind !== 'reply') throw new Error(JSON.stringify(outcome));
  return outcome.reply;
}

describe('a WebSocket', () => {
  it('sends and receives messages until the user stops it', async () => {
    const closed = vi.fn();
    const url = await serveSocket(peer => {
      peer.on('message', data => peer.send(`echo ${data.toString()}`));
      peer.on('close', closed);
    });
    const sending = engine.send({ url, socket }, {}, { sendId: 'a' });
    await logWith('a', 'Connected.');
    expect(await say('a', 'hé')).toMatchObject({ kind: 'sent' });
    const entries = await logWith('a', 'echo hé');
    expect(entries.map(({ from }) => from)).toEqual(['connection', 'user', 'server']);
    await stop('a');
    const reply = replyOf(await sending);
    expect(reply.status).toBe(101);
    expect(reply.live).toMatchObject({ kind: 'socket', liveId: 'a', endedBy: 'user', code: 1000 });
    await vi.waitFor(() => expect(closed.mock.calls[0][0]).toBe(1000));
    // The log is there as long as the reply is.
    await logWith('a', 'echo hé');
    await engine.handle({ type: 'discard', replyIds: [reply.replyId] });
    await expect(engine.call('live-read', { liveId: 'a', from: 0 })).rejects.toThrow('gone');
  });

  it('tells when it opens, and of new entries', async () => {
    const url = await serveSocket(peer => peer.send('hello'));
    const sending = engine.send({ url, socket }, {}, { sendId: 'a' });
    await vi.waitFor(() => expect(engine.notices.at(-1)?.nextId).toBe(3));
    expect(engine.notices[0]).toMatchObject({ liveId: 'a', kind: 'socket', nextId: 1 });
    await stop('a');
    await sending;
  });

  it('reads a message that came with the answer to the handshake, and one in pieces', async () => {
    const url = await serveSocket(peer => {
      peer.send('at once');
      peer.send('first ', { fin: false });
      peer.ping();
      peer.send('last');
      peer.close(4001, 'enough');
    });
    const reply = replyOf(await engine.send({ url, socket }, {}, { sendId: 'a' }));
    expect(reply.live).toMatchObject({ endedBy: 'server', code: 4001, reason: 'enough' });
    await logWith('a', 'at once');
    await logWith('a', 'first last');
  });

  it('asks for the protocols of the request, and shows the one the server chose', async () => {
    const url = await serveSocket(peer => peer.close(), {
      handleProtocols: protocols => (protocols.has('b') ? 'b' : false)
    });
    const request = { url, socket: { protocols: ['a', 'b'] } };
    expect(replyOf(await engine.send(request)).live?.protocol).toBe('b');
  });

  it('sends no body and no method of the request it was before', async () => {
    const seen = vi.fn();
    const url = await serveSocket((peer, { method, headers }) => {
      seen(method, headers['content-type'], headers['content-length']);
      peer.close();
    });
    const body = { kind: 'json' as const, text: '{"a": 1}' };
    replyOf(await engine.send({ url, socket, method: 'POST', body }));
    expect(seen).toHaveBeenCalledWith('GET', undefined, undefined);
  });

  it('shows any other answer as an ordinary reply', async () => {
    const url = await serve((_request, response) => response.writeHead(403).end('not you'));
    const reply = replyOf(await engine.send({ url, socket }));
    expect(reply).toMatchObject({ status: 403, body: { firstPart: { text: 'not you' } } });
    expect(reply.live).toBeUndefined();
  });

  it('reads an event stream in answer to it as an ordinary reply', async () => {
    const port = await listen(
      http.createServer((_request, response) =>
        response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: a\n\n')
      )
    );
    const url = `ws://127.0.0.1:${port}`;
    const reply = replyOf(await engine.send({ url, socket }, {}, { sendId: 'a', isWatched: true }));
    expect(reply.live).toBeUndefined();
  });

  it('refuses an answer that is not to its handshake', async () => {
    const server = http.createServer();
    server.on('upgrade', (_request, peer) =>
      peer.end(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: x\r\n\r\n'
      )
    );
    const url = `ws://127.0.0.1:${await listen(server)}`;
    expect(await engine.send({ url, socket })).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('handshake')
    });
  });

  it('lives longer than the time limit of the request, which other requests need not wait for', async () => {
    const url = await serveSocket(peer => void setTimeout(() => peer.send('late'), 400));
    const settings = { timeoutMs: 200 };
    const open = Array.from({ length: 8 }, (_, index) =>
      engine.send({ url, socket, settings }, {}, { sendId: `s${index}` })
    );
    for (const index of open.keys()) await logWith(`s${index}`, 'late');
    const other = await engine.send({ url: url.replace('ws:', 'http:'), settings });
    expect(replyOf(other).status).toBe(404);
    for (const index of open.keys()) await stop(`s${index}`);
    for (const outcome of await Promise.all(open)) expect(replyOf(outcome).status).toBe(101);
  });

  it('ends at once when the send is cancelled, and forgets its log', async () => {
    const closed = vi.fn();
    const url = await serveSocket(peer => peer.on('close', closed));
    const sending = engine.send({ url, socket }, {}, { sendId: 'a' });
    await logWith('a', 'Connected.');
    await engine.handle({ type: 'cancel', sendId: 'a' });
    expect(await sending).toEqual({ kind: 'cancelled' });
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    await expect(engine.call('live-read', { liveId: 'a', from: 0 })).rejects.toThrow('gone');
  });

  it('says so when the connection is lost', async () => {
    const url = await serveSocket(peer => peer.terminate());
    const reply = replyOf(await engine.send({ url, socket }));
    expect(reply.live?.endedBy).toBe('loss');
    expect(reply.body.problem).toMatchObject({ kind: 'incomplete' });
  });

  it('goes through a proxy with CONNECT, without TLS as well', async () => {
    const asked: string[] = [];
    const proxy = http.createServer((_request, response) => response.writeHead(500).end());
    proxy.on('connect', (request, client: Socket) => {
      asked.push(request.url ?? '');
      const target = connect(Number(request.url?.split(':')[1]), '127.0.0.1', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n');
        target.pipe(client).pipe(target);
      });
      target.on('error', () => client.destroy());
      client.on('error', () => target.destroy());
    });
    const proxyPort = await listen(proxy);
    const url = await serveSocket(peer => peer.close(1000, 'through'));
    const reply = replyOf(
      await engine.send(
        { url: url.replace('127.0.0.1', 'socket.example'), socket },
        { network: { proxy: { kind: 'manual', url: `http://127.0.0.1:${proxyPort}` } } }
      )
    );
    expect(reply.live?.reason).toBe('through');
    expect(asked).toEqual([`socket.example:${new URL(url).port}`]);
  });

  describe('and secrets', () => {
    const message = {
      message: secretText(SECRET, 'key'),
      secrets: [{ name: 'key', value: SECRET }]
    };

    it('asks before one goes to a server the environment does not name', async () => {
      const received = vi.fn();
      const url = await serveSocket(peer =>
        peer.on('message', data => {
          received(data.toString());
          peer.send(`you said ${data.toString()}`);
        })
      );
      const sending = engine.send({ url, socket }, { secrets }, { sendId: 'a' });
      await logWith('a', 'Connected.');
      const send = (allowedSecrets: string[]) =>
        engine.call('live-send', { liveId: 'a', ...message, allowedSecrets });
      const origin = url.replace('ws:', 'http:');
      const question = { origin, secrets: ['key'], canRemember: true };
      expect(await send([])).toMatchObject({ kind: 'ask', ask: question });
      expect(await send(['other'])).toMatchObject({ kind: 'ask' });
      expect(received).not.toHaveBeenCalled();
      expect(await send(['key'])).toEqual({ kind: 'sent', origin });
      expect(await send([])).toMatchObject({ kind: 'sent' });
      const entries = await logWith('a', 'you said ••••');
      expect(received).toHaveBeenCalledWith(SECRET);
      expect(JSON.stringify(entries)).not.toContain(SECRET);
      await stop('a');
      await sending;
    });

    it('does not show a value in the question that became a secret meanwhile', async () => {
      const url = await serveSocket(() => {});
      const sending = engine.send({ url, socket }, { secrets }, { sendId: 'a' });
      await logWith('a', 'Connected.');
      const port = new URL(url).port;
      const asked = await engine.call('live-send', {
        ...message,
        liveId: 'a',
        secrets: [...message.secrets, { name: 'port', value: port }],
        allowedSecrets: []
      });
      expect(asked).toMatchObject({ kind: 'ask', ask: { canRemember: false } });
      expect(JSON.stringify(asked)).not.toContain(port);
      await stop('a');
      await sending;
    });

    it('hides one in binary messages, in the reason of a close and in what is new since', async () => {
      const url = await serveSocket(peer => {
        peer.on('message', data => {
          peer.send(Buffer.from(`xx${data.toString()}`), { binary: true });
          peer.send(Buffer.from([1, 2, 255]), { binary: true });
          peer.close(4000, `bad key ${data.toString()}`);
        });
      });
      const baseUrl = url.replace('ws:', 'http:');
      const sending = engine.send({ url, socket }, { baseUrl }, { sendId: 'a' });
      await logWith('a', 'Connected.');
      await engine.call('live-send', { liveId: 'a', ...message, allowedSecrets: [] });
      const reply = replyOf(await sending);
      const entries = await logWith('a', '01 02 ff');
      expect(entries.find(({ kind }) => kind === 'binary')?.preview).toContain('not shown');
      expect(JSON.stringify([reply, entries])).not.toContain(SECRET);
      expect(JSON.stringify([reply, entries])).not.toContain(Buffer.from(SECRET).toString('hex'));
    });
  });
});

describe('an event stream', () => {
  const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' };

  it('shows its events while they arrive, and is a whole reply when the user stops it', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, headers);
      response.write(`retry: 500\nid: 7\nevent: price\ndata: 12\n\ndata: ${SECRET}\n\n`);
    });
    const checks: HttpCheck[] = [
      { id: 'c', kind: 'status', operator: 'equals', expected: '200' },
      { id: 't', kind: 'time', expected: '5000' }
    ];
    const sending = engine.send({ url }, { secrets }, { sendId: 'a', isWatched: true, checks });
    const entries = await logWith('a', '••••');
    expect(entries[0]).toMatchObject({ event: 'price', eventId: '7', preview: '12' });
    await stop('a');
    const reply = replyOf(await sending);
    expect(reply.live).toMatchObject({ kind: 'stream', endedBy: 'user', retryMs: 500 });
    expect(reply.body.problem).toBeUndefined();
    expect(reply.body.firstPart?.text).toContain('data: 12');
    expect(reply.checks?.map(({ isPassed }) => isPassed)).toEqual([true, true]);
  });

  it('is read like any other reply when nobody looks, within the time limit', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, headers);
      response.write('data: 1\n\n');
    });
    const outcome = await engine.send({ url, settings: { timeoutMs: 200 } });
    const reply = replyOf(outcome);
    expect(reply.live).toBeUndefined();
    expect(reply.body.problem).toMatchObject({ kind: 'incomplete' });
  });

  it('outlives the time limit when somebody does, and ends with the server', async () => {
    const url = await serve(async (_request, response) => {
      response.writeHead(200, headers);
      response.write('data: 1\n\n');
      await wait(400);
      response.end('data: 2\n\n');
    });
    const settings = { timeoutMs: 200 };
    const reply = replyOf(
      await engine.send({ url, settings }, {}, { sendId: 'a', isWatched: true })
    );
    expect(reply.live?.endedBy).toBe('server');
    await logWith('a', '2');
  });

  it('hides a value that is captured from it afterwards', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { ...headers, 'X-Session': 'session-9f8e' });
      response.end('data: your session is session-9f8e\n\n');
    });
    const captures = [{ id: 'c', variable: 'session', kind: 'header' as const, name: 'X-Session' }];
    replyOf(await engine.send({ url }, {}, { sendId: 'a', isWatched: true, captures }));
    await logWith('a', 'your session is ••••');
  });

  it('ends when the connection breaks, with what came', async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, headers);
      response.write('data: 1\n\n', () => response.destroy());
    });
    const reply = replyOf(await engine.send({ url }, {}, { isWatched: true }));
    expect(reply.live?.endedBy).toBe('loss');
  });
});

it('answers with the end of a server that breaks the protocol', async () => {
  const server = createServer(peer => {
    peer.once('data', data => {
      const key = /sec-websocket-key: (.*)\r\n/i.exec(data.toString())?.[1] ?? '';
      void import('node:crypto').then(({ createHash }) => {
        const accept = createHash('sha1')
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest('base64');
        peer.write(
          `HTTP/1.1 101 Go\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        // A frame with a bit no extension was agreed on for.
        peer.write(Buffer.from([0xc1, 0x01, 0x61]));
      });
    });
    peer.on('error', () => {});
  });
  const reply = replyOf(
    await engine.send({ url: `ws://127.0.0.1:${await listen(server)}`, socket })
  );
  expect(reply.live).toMatchObject({ endedBy: 'loss', code: 1002 });
});
