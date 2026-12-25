import http, { type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  MockExample,
  MockLogEntry,
  MockRoute,
  MockSettings
} from '@ext/http/shared/mock/mock.types';
import { startMockServer, type MockServer } from './mockServer';

const example = (name: string, more: Partial<MockExample> = {}): MockExample => ({
  id: name,
  name,
  status: 200,
  statusText: 'OK',
  headers: [{ name: 'Content-Type', value: 'application/json' }],
  body: `{"from":"${name}"}`,
  ...more
});
const route = (method: string, path: string, ...examples: MockExample[]): MockRoute => ({
  requestId: path,
  method,
  path,
  query: [],
  examples
});

const open: MockServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map(server => server.close()));
});

async function start(routes: MockRoute[], more: Partial<MockSettings> = {}, port?: number) {
  const settings = { routes, delayMs: 0, allowsWebPages: false, ...more };
  const entries: Omit<MockLogEntry, 'id'>[] = [];
  const server = await startMockServer(port, settings, {
    onRequest: entry => entries.push(entry),
    onFailure: message => expect.fail(message)
  });
  open.push(server);
  return { server, entries, settings };
}

interface Reply {
  status: number;
  statusText: string;
  headers: IncomingHttpHeaders;
  body: string;
}
const ask = (
  { port }: MockServer,
  path: string,
  {
    method = 'GET',
    headers = {},
    body
  }: { method?: string; headers?: OutgoingHttpHeaders; body?: string | Buffer } = {}
): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path, method, headers, agent: false },
      reply => {
        let text = '';
        reply.setEncoding('utf8');
        reply.on('data', chunk => (text += chunk));
        reply.on('end', () =>
          resolve({
            status: reply.statusCode ?? 0,
            statusText: reply.statusMessage ?? '',
            headers: reply.headers,
            body: text
          })
        );
        reply.on('error', reject);
      }
    );
    request.on('error', reject);
    request.end(body);
  });

describe('startMockServer', () => {
  it('listens on 127.0.0.1 and nowhere else', async () => {
    const listen = vi.spyOn(net.Server.prototype, 'listen');
    const { server } = await start([]);
    expect(listen.mock.calls[0][0]).toMatchObject({ host: '127.0.0.1' });
    const bound = listen.mock.contexts[0] as net.Server;
    expect(bound.address()).toEqual({ address: '127.0.0.1', family: 'IPv4', port: server.port });
    listen.mockRestore();
  });

  it('answers with the example, as UTF-8, and logs its name', async () => {
    const body = '{"name":"Größe ✓"}';
    const { server, entries } = await start([
      route('POST', '/users/{{id}}', example('Made', { status: 201, statusText: 'Made it', body }))
    ]);
    const reply = await ask(server, '/users/7?token=s3cret', { method: 'POST', body: 'hello' });
    expect(reply).toMatchObject({ status: 201, statusText: 'Made it', body });
    expect(reply.headers['content-length']).toBe(String(Buffer.byteLength(body)));
    expect(entries).toEqual([
      {
        at: expect.any(Number),
        method: 'POST',
        path: '/users/7?token=…',
        status: 201,
        result: { kind: 'example', name: 'Made' }
      }
    ]);
  });

  it('leaves out headers that are about another connection, and those Node refuses', async () => {
    const headers = [
      ['Content-Length', '3'],
      ['transfer-encoding', 'chunked'],
      ['Content-Encoding', 'gzip'],
      ['Connection', 'upgrade'],
      ['Keep-Alive', 'timeout=1'],
      ['Upgrade', 'x'],
      ['Trailer', 'X-T'],
      ['Date', 'long ago'],
      ['Access-Control-Allow-Origin', '*'],
      ['Access-Control-Allow-Credentials', 'true'],
      ['bad name', 'x'],
      ['', 'x'],
      ['X-Masked', '••••'],
      ['X-Split', 'a\r\nX-Injected: 1'],
      ['X-Twice', '1'],
      ['X-Twice', '2']
    ].map(([name, value]) => ({ name, value }));
    const { server } = await start([
      route('GET', '/', example('a', { headers, statusText: 'O\nK', body: 'whole body' }))
    ]);
    const reply = await ask(server, '/');
    expect(reply).toMatchObject({ status: 200, statusText: 'OK', body: 'whole body' });
    expect(Object.keys(reply.headers).sort()).toEqual([
      'connection',
      'content-length',
      'cross-origin-resource-policy',
      'date',
      'x-twice'
    ]);
    expect(reply.headers['x-twice']).toBe('1, 2');
    expect(reply.headers.date).not.toBe('long ago');
  });

  it('sends no body with 204 and 304, or to HEAD', async () => {
    const { server } = await start([
      route('GET', '/204', example('a', { status: 204 })),
      route('GET', '/304', example('a', { status: 304 })),
      route('GET', '/', example('a', { body: '12345' }))
    ]);
    expect(await ask(server, '/204')).toMatchObject({ status: 204, body: '' });
    expect(await ask(server, '/304')).toMatchObject({ status: 304, body: '' });
    const head = await ask(server, '/', { method: 'HEAD' });
    expect(head).toMatchObject({ status: 200, body: '' });
    expect(head.headers['content-length']).toBe('5');
  });

  it('sends the example a caller asks for', async () => {
    const { server, entries } = await start([
      route('GET', '/', example('Found'), example('Gone', { status: 404 }))
    ]);
    const askFor = (headers: OutgoingHttpHeaders) => ask(server, '/', { headers });
    expect((await askFor({ 'X-Mock-Example': 'Gone' })).body).toBe('{"from":"Gone"}');
    expect((await askFor({ 'X-Mock-Status': '404' })).status).toBe(404);
    const none = await askFor({ 'X-Mock-Status': '500' });
    expect(none.status).toBe(404);
    expect(JSON.parse(none.body).examples).toHaveLength(2);
    expect(entries.at(-1)?.result).toEqual({ kind: 'no-match' });
  });

  it('says what it has when nothing matches, 20 routes at most', async () => {
    const { server, entries } = await start(
      Array.from({ length: 30 }, (_, index) => route('GET', `/r${index}`, example('a')))
    );
    const reply = await ask(server, '/%E0%A4%A?token=s3cret');
    expect(reply.status).toBe(404);
    expect(reply.headers['content-type']).toContain('application/json');
    expect(reply.body).not.toContain('s3cret');
    const { error, routes, routeCount } = JSON.parse(reply.body);
    expect(error).toContain('GET /%E0%A4%A');
    expect(routes).toHaveLength(20);
    expect(routes[0]).toBe('GET /r0');
    expect(routeCount).toBe(30);
    expect(entries[0]).toMatchObject({ status: 404, result: { kind: 'no-match' } });
  });

  it('refuses a request for another host, whatever its port', async () => {
    const { server, entries } = await start([route('GET', '/', example('a'))]);
    const { port } = server;
    const statusFor = async (host: string) =>
      (await ask(server, '/', { headers: { host, origin: 'http://evil.test' } })).status;
    for (const host of [
      'evil.test',
      `evil.test:${port}`,
      '127.0.0.1',
      `127.0.0.1:${port + 1}`,
      `localhost.evil.test:${port}`,
      `127.0.0.2:${port}`
    ]) {
      expect(await statusFor(host), host).toBe(403);
    }
    expect(entries.every(({ result }) => result.kind === 'refused-host')).toBe(true);
    for (const host of [`127.0.0.1:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
      expect(await statusFor(host), host).toBe(200);
    }
  });

  describe('for web pages', () => {
    const origin = 'http://localhost:5173';
    const preflight = {
      method: 'OPTIONS',
      headers: {
        origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type,x-mock-status'
      }
    };
    const corsOf = ({ headers }: Reply) =>
      Object.keys(headers).filter(name => name.startsWith('access-control-'));

    it('gives no permission by itself', async () => {
      const { server } = await start([route('GET', '/', example('a'))]);
      const reply = await ask(server, '/', { headers: { origin } });
      expect(reply.status).toBe(200);
      expect(corsOf(reply)).toEqual([]);
      const asked = await ask(server, '/', preflight);
      expect(asked.status).toBe(404);
      expect(corsOf(asked)).toEqual([]);
    });

    it('keeps other pages from showing it as a picture or running it, whatever was saved', async () => {
      const headers = [{ name: 'Cross-Origin-Resource-Policy', value: 'cross-origin' }];
      const { server, settings } = await start([route('GET', '/', example('a', { headers }))]);
      const policy = async (path: string) =>
        (await ask(server, path)).headers['cross-origin-resource-policy'];
      expect(await policy('/')).toBe('same-origin');
      expect(await policy('/nothing')).toBe('same-origin');
      server.update({ ...settings, allowsWebPages: true });
      expect(await policy('/')).toBeUndefined();
    });

    it('lets the page that asks read it once that is on, without credentials', async () => {
      const headers = [
        { name: 'Vary', value: 'Accept' },
        { name: 'Access-Control-Allow-Origin', value: 'https://prod.test' },
        { name: 'Access-Control-Allow-Credentials', value: 'true' }
      ];
      const { server, settings } = await start([route('GET', '/', example('a', { headers }))]);
      server.update({ ...settings, allowsWebPages: true });
      const reply = await ask(server, '/', { headers: { origin } });
      expect(reply.headers['access-control-allow-origin']).toBe(origin);
      expect(reply.headers['access-control-allow-credentials']).toBeUndefined();
      expect(reply.headers.vary).toBe('Origin, Accept');
      const missing = await ask(server, '/nothing', { headers: { origin } });
      expect(missing.headers['access-control-allow-origin']).toBe(origin);
      expect(corsOf(await ask(server, '/'))).toEqual([]);

      const asked = await ask(server, '/anything', preflight);
      expect(asked).toMatchObject({ status: 204, body: '' });
      expect(asked.headers).toMatchObject({
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'PUT',
        'access-control-allow-headers': 'content-type,x-mock-status'
      });
      expect(asked.headers['access-control-allow-credentials']).toBeUndefined();
    });
  });

  it('takes bodies of up to 1 MB, and closes the connection of a longer one', async () => {
    const { server, entries } = await start([route('POST', '/', example('a'))]);
    const megabyte = Buffer.alloc(1024 * 1024);
    expect((await ask(server, '/', { method: 'POST', body: megabyte })).status).toBe(200);

    const socket = net.connect(server.port, '127.0.0.1');
    // Closed while it still sends, which is what this is about.
    socket.on('error', () => undefined);
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.resume();
    socket.write(
      `POST / HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nContent-Length: 9000000\r\n\r\n`
    );
    socket.write(Buffer.alloc(3 * 1024 * 1024));
    await closed;
    await vi.waitFor(() => expect(entries.at(-1)?.result).toEqual({ kind: 'too-large' }));
    expect((await ask(server, '/', { method: 'POST' })).status).toBe(200);
  });

  it('goes on after a connection that sends no HTTP', async () => {
    const { server } = await start([route('GET', '/', example('a'))]);
    const socket = net.connect(server.port, '127.0.0.1');
    socket.on('error', () => undefined);
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.resume();
    socket.write('\u0000\u0001nonsense\r\n\r\n');
    await closed;
    expect((await ask(server, '/')).status).toBe(200);
  });

  it('waits before it answers, and stops waiting when the client leaves', async () => {
    const { server, entries, settings } = await start([route('GET', '/', example('a'))], {
      delayMs: 150
    });
    const before = performance.now();
    expect((await ask(server, '/')).status).toBe(200);
    expect(performance.now() - before).toBeGreaterThan(140);

    server.update({ ...settings, delayMs: 10_000 });
    const request = http.get({ host: '127.0.0.1', port: server.port, agent: false });
    request.on('error', () => undefined);
    await new Promise(resolve => request.once('socket', s => s.once('connect', resolve)));
    setTimeout(() => request.destroy(), 50);
    await vi.waitFor(() => expect(entries).toHaveLength(2), { timeout: 3000 });
    expect(entries[1]).toMatchObject({ status: undefined, result: { kind: 'left' } });
  });

  it('refuses a port that is taken, and frees its own at once when it is closed', async () => {
    const { server } = await start([], { delayMs: 10_000 });
    await expect(start([], {}, server.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const waiting = ask(server, '/').catch(err => err.code);
    await new Promise(resolve => setTimeout(resolve, 50));
    await server.close();
    expect(await waiting).toBe('ECONNRESET');
    const again = await start([], {}, server.port);
    expect(again.server.port).toBe(server.port);
  });

  it('serves changed routes without a restart', async () => {
    const { server, settings } = await start([route('GET', '/', example('a'))]);
    server.update({ ...settings, routes: [route('GET', '/new', example('b'))] });
    expect((await ask(server, '/')).status).toBe(404);
    expect((await ask(server, '/new')).body).toBe('{"from":"b"}');
  });
});
