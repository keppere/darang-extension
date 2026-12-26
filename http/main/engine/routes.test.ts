import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TunnelLease, TunnelTarget } from '@host/main/dbTunnels';
import {
  LOCALHOST_CERTIFICATE,
  LOOPBACK_CERTIFICATE,
  OTHER_CERTIFICATE
} from './testing/certificates';
import { closeServers, listen, startEngine } from './testing/engineHarness';
import { NTLM, NTLM_SECRETS, ntlmListener } from './testing/ntlmServer';

type Engine = Awaited<ReturnType<typeof startEngine>>;

/** The far end of a route: a socket that leads to `port` here, whatever server was asked for. */
class Relay {
  readonly targets: TunnelTarget[] = [];
  readonly released: (Error | undefined)[] = [];
  readonly sockets = new Set<Socket>();
  held = 0;
  /** The tunnel's own words, once it is lost. */
  lost?: string;
  private servers: Server[] = [];

  constructor(
    private readonly folder: string,
    readonly port: number
  ) {}

  readonly lease = async (_route: unknown, target: TunnelTarget): Promise<TunnelLease> => {
    this.targets.push(target);
    const socketPath = join(this.folder, `relay-${this.targets.length}.sock`);
    const server = createServer(near => {
      const far = connect(this.port, '127.0.0.1');
      for (const socket of [near, far]) {
        this.sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => [near, far].forEach(end => end.destroy()));
      }
      near.pipe(far).pipe(near);
    });
    this.servers.push(server);
    await new Promise<void>(resolve => server.listen(socketPath, resolve));
    this.held++;
    let isReleased = false;
    return {
      socketPath,
      release: async failure => {
        if (!isReleased) this.held--;
        isReleased = true;
        this.released.push(failure);
        return failure && this.lost ? new Error(this.lost) : failure;
      }
    };
  };

  cut(words: string): void {
    this.lost = words;
    for (const socket of this.sockets) socket.destroy();
  }

  close(): void {
    for (const socket of this.sockets) socket.destroy();
    for (const server of this.servers) server.close();
  }
}

let folder: string;
let engine: Engine | undefined;
let relay: Relay;

async function through(server: http.Server | https.Server): Promise<Engine> {
  relay = new Relay(folder, await listen(server));
  engine = await startEngine({ lease: relay.lease });
  return engine;
}

/** A port that must stay untouched: the one a request would reach without its route. */
async function trap(): Promise<{ port: number; connections: () => number }> {
  let count = 0;
  const port = await listen(
    createServer(socket => {
      count++;
      socket.destroy();
    })
  );
  return { port, connections: () => count };
}

const viaHost = { network: { route: { sshTunnel: { hostId: 'h1' } } } };
const viaCluster = (baseUrl: string) => ({
  baseUrl,
  network: {
    route: {
      kubeTunnel: { clusterId: 'c1', namespace: 'shop', kind: 'service', name: 'web', port: 80 }
    }
  }
});

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'darang-route-'));
});
afterEach(async () => {
  closeServers();
  relay?.close();
  await engine?.stop();
  engine = undefined;
  await rm(folder, { recursive: true, force: true });
});

describe('a route through a saved host', () => {
  it('keeps one tunnel for the messages of NTLM, and gives it back', async () => {
    const { listener, seen } = ntlmListener();
    const { send } = await through(http.createServer(listener));
    const outcome = await send(
      { url: 'http://intranet.test/', auth: NTLM },
      { ...viaHost, baseUrl: 'http://intranet.test', secrets: NTLM_SECRETS }
    );
    expect(outcome).toMatchObject({ kind: 'reply', reply: { status: 200 } });
    expect(seen.map(({ step }) => step)).toEqual(['negotiate', 'authenticate']);
    expect(relay.targets).toHaveLength(1);
    await vi.waitFor(() => expect(relay.held).toBe(0));
  });

  it('carries each hop, redirects to other servers too, and nothing goes out directly', async () => {
    const [first, second] = [await trap(), await trap()];
    const hosts: (string | undefined)[] = [];
    const { send } = await through(
      http.createServer((request, response) => {
        hosts.push(request.headers.host);
        if (request.url === '/start') {
          response.writeHead(302, { Location: `http://127.0.0.1:${second.port}/end` }).end();
        } else response.end('ok');
      })
    );
    expect(await send({ url: `http://localhost:${first.port}/start` }, viaHost)).toMatchObject({
      kind: 'reply',
      reply: { status: 200, hops: [{ route: 'bastion' }, { route: 'bastion' }] }
    });
    expect(hosts).toEqual([`localhost:${first.port}`, `127.0.0.1:${second.port}`]);
    expect(relay.targets).toEqual([
      { host: 'localhost', port: first.port },
      { host: '127.0.0.1', port: second.port }
    ]);
    expect([first.connections(), second.connections()]).toEqual([0, 0]);
    expect(relay.held).toBe(0);
  });

  it('dials the port of the scheme, and an IPv6 address without its brackets', async () => {
    const { send } = await through(http.createServer((_request, response) => response.end('ok')));
    await send({ url: 'http://api.internal.test/' }, viaHost);
    await send({ url: 'https://[fd00::1]/' }, viaHost);
    expect(relay.targets).toEqual([
      { host: 'api.internal.test', port: 80 },
      { host: 'fd00::1', port: 443 }
    ]);
  });

  it.each([
    ['localhost', LOCALHOST_CERTIFICATE, true],
    ['localhost', OTHER_CERTIFICATE, false],
    ['other.example.test', OTHER_CERTIFICATE, true],
    ['127.0.0.1', LOOPBACK_CERTIFICATE, true],
    // Node checks for `localhost` when it is given no name.
    ['127.0.0.1', LOCALHOST_CERTIFICATE, false]
  ])(
    'checks the certificate for the name in the URL (%s)',
    async (host, certificate, isTrusted) => {
      const names: unknown[] = [];
      const server = https.createServer(certificate, (_request, response) => response.end('ok'));
      server.on('secureConnection', socket => names.push(socket.servername));
      const { send } = await through(server);
      const outcome = await send({ url: `https://${host}:8443/` }, viaHost);
      expect(outcome.kind).toBe(isTrusted ? 'reply' : 'failed');
      if (isTrusted) expect(names).toEqual([host === '127.0.0.1' ? false : host]);
      else expect(outcome).toMatchObject({ message: expect.stringContaining('another name') });
    }
  );

  it('that is gone, closed or not installed sends nothing', async () => {
    const target = await trap();
    const url = `http://127.0.0.1:${target.port}/`;
    const refusing = await startEngine({
      lease: async () => {
        throw new Error(
          "SSH tunnel: bastion's key changed, so the database connection was refused."
        );
      }
    });
    engine = refusing;
    expect(await refusing.send({ url }, viaHost)).toMatchObject({
      kind: 'failed',
      message:
        'Nothing was sent: the way through "bastion" could not be opened. ' +
        "Bastion's key changed, so the request was refused."
    });
    await refusing.stop();
    const closed = await startEngine({
      lease: async () => ({ socketPath: join(folder, 'gone'), release: async failure => failure })
    });
    engine = closed;
    expect(await closed.send({ url }, viaHost)).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('"bastion" is closed')
    });
    await closed.stop();
    // An empty path would make Node dial the host itself.
    const empty = await startEngine({
      lease: async () => ({ socketPath: '', release: async () => undefined })
    });
    engine = empty;
    expect(await empty.send({ url }, viaHost)).toMatchObject({ kind: 'failed' });
    await empty.stop();
    engine = await startEngine({ nameOf: async () => undefined });
    expect(await engine.send({ url }, viaHost)).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('SSH host this environment goes through is not saved')
    });
    expect(target.connections()).toBe(0);
  });

  it('lost before the reply or in the middle of the body, is named, without a word about databases', async () => {
    const lost = 'The SSH tunnel to "bastion" was closed, so the database cannot be reached.';
    const { send } = await through(
      http.createServer((request, response) => {
        if (request.url === '/body') {
          response.writeHead(200, { 'Content-Length': '100' });
          response.write('half', () => setTimeout(() => relay.cut(lost), 20));
        } else relay.cut(lost);
      })
    );
    const message = expect.stringMatching(/^The connection through "bastion" was lost/);
    expect(await send({ url: 'http://api.test/' }, viaHost)).toMatchObject({
      kind: 'failed',
      message,
      hops: [{ route: 'bastion' }]
    });
    expect(await send({ url: 'http://api.test/body' }, viaHost)).toMatchObject({
      kind: 'reply',
      reply: { body: { size: 4, problem: { kind: 'incomplete', message } } }
    });
    expect(relay.held).toBe(0);
  });

  it('that cannot reach the server says where the connection ended', async () => {
    const { send } = await through(http.createServer(request => request.socket.destroy()));
    expect(await send({ url: 'http://api.test/' }, viaHost)).toMatchObject({
      kind: 'failed',
      message:
        'The connection through "bastion" ended without a reply. api.test may not be reachable from there.'
    });
  });

  it('ends a cancelled send at once while it opens, and gives the late tunnel back', async () => {
    const opened = Promise.withResolvers<TunnelLease>();
    const lease = vi.fn(() => opened.promise);
    const release = vi.fn(async () => undefined);
    const slow = (engine = await startEngine({ lease }));
    const sent = slow.send({ url: 'http://api.test/' }, viaHost, { sendId: 'c' });
    await expect.poll(() => lease.mock.calls.length).toBe(1);
    await slow.handle({ type: 'cancel', sendId: 'c' });
    expect(await sent).toEqual({ kind: 'cancelled' });
    opened.resolve({ socketPath: '/nowhere', release });
    await expect.poll(() => release.mock.calls.length).toBe(1);
  });

  it('counts opening it in the time limit', async () => {
    engine = await startEngine({ lease: () => new Promise(() => {}) });
    const settings = { timeoutMs: 30 };
    expect(await engine.send({ url: 'http://api.test/', settings }, viaHost)).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('could not be reached within 30 ms')
    });
  });

  it('holds no tunnel while a question waits', async () => {
    const { send, call } = await through(
      http.createServer((request, response) => {
        if (request.url?.startsWith('/end')) response.end('ok');
        else response.writeHead(307, { Location: 'http://other.test/end?k=hidden' }).end();
      })
    );
    const environment = {
      ...viaHost,
      baseUrl: 'http://api.test',
      secrets: [{ id: 's', name: 'key', value: 'hidden' }]
    };
    const url = 'http://api.test/?k={{key}}';
    expect(await send({ url }, environment, { sendId: 'q' })).toMatchObject({ kind: 'ask' });
    expect(relay.held).toBe(0);
    const answered = await call('answer', { sendId: 'q', isAllowed: true });
    expect(answered).toMatchObject({ kind: 'reply', reply: { status: 200 } });
    expect(relay.targets.map(({ host }) => host)).toEqual(['api.test', 'other.test']);
  });
});

describe('a route into a cluster', () => {
  it('carries the origin of the base URL, whatever its name is', async () => {
    const { send } = await through(
      http.createServer((request, response) => {
        if (request.url === '/a') response.writeHead(302, { Location: '/b' }).end();
        else response.end(request.headers.host);
      })
    );
    const environment = viaCluster('http://shop.example.com/api');
    expect(await send({ url: 'http://shop.example.com/a' }, environment)).toMatchObject({
      kind: 'reply',
      reply: { body: { firstPart: { text: 'shop.example.com' } } }
    });
  });

  it('refuses every other origin before it asks or opens anything, after a redirect too', async () => {
    const { send } = await through(
      http.createServer((_request, response) => {
        response.writeHead(307, { Location: 'http://other.test/?k=hidden' }).end();
      })
    );
    const environment = {
      ...viaCluster('http://web.shop.svc'),
      allowedOrigins: ['http://allowed.test'],
      secrets: [{ id: 's', name: 'key', value: 'hidden' }]
    };
    for (const url of [
      'http://allowed.test/',
      'http://web.shop.svc:81/',
      'http://a.test/{{key}}'
    ]) {
      expect(await send({ url }, environment)).toMatchObject({
        kind: 'failed',
        message: expect.stringContaining('Service shop/web of a cluster'),
        hops: []
      });
    }
    expect(relay.targets).toEqual([]);
    expect(await send({ url: 'http://web.shop.svc/' }, environment)).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('Nothing was sent to http://other.test'),
      hops: [{ status: 307 }]
    });
    expect(relay.targets).toHaveLength(1);
  });

  it('keeps the cluster’s own words for what went wrong', async () => {
    const { send } = await through(
      http.createServer(() => relay.cut('Nothing is listening on port 80 in that pod.'))
    );
    expect(await send({ url: 'http://web' }, viaCluster('http://web'))).toMatchObject({
      kind: 'failed',
      message: 'The request through "bastion" failed. Nothing is listening on port 80 in that pod.'
    });
  });
});
