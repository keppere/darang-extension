import { createPrivateKey } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLIENT_ARCHIVE,
  CLIENT_CERTIFICATE,
  LOCALHOST_CERTIFICATE,
  LOOPBACK_CERTIFICATE,
  OTHER_CERTIFICATE,
  TEST_CA
} from './testing/certificates';
import { closeServers, listen, serve, startEngine } from './testing/engineHarness';
import { NTLM, NTLM_SECRETS, ntlmListener } from './testing/ntlmServer';

let engine: Awaited<ReturnType<typeof startEngine>>;
let folder: string;
beforeEach(async () => {
  engine = await startEngine();
  folder = await mkdtemp(join(tmpdir(), 'darang-network-'));
});
afterEach(async () => {
  closeServers();
  await engine.stop();
  await rm(folder, { recursive: true, force: true });
});

async function file(name: string, content: string | Buffer): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, content);
  return path;
}

const serveTls = (
  options: https.ServerOptions,
  handler: http.RequestListener = (_request, response) => response.end('ok')
) => listen(https.createServer(options, handler));

/** A port of the target's own, which must stay untouched when a proxy is set. */
async function trap(): Promise<{ port: number; connections: () => number }> {
  let count = 0;
  const server = createServer(socket => {
    count++;
    socket.destroy();
  });
  return { port: await listen(server), connections: () => count };
}

interface ProxySeen {
  method: string;
  target: string;
  host: string | undefined;
  authorization: string | undefined;
}

/** A proxy that sends everything on to `port`, wherever it was asked to go. */
async function startProxy(
  port: number,
  {
    tls,
    password,
    status = 200
  }: { tls?: https.ServerOptions; password?: string; status?: number } = {}
) {
  const seen: ProxySeen[] = [];
  const isLetIn = (request: http.IncomingMessage): boolean => {
    const authorization = request.headers['proxy-authorization'];
    const { method = '', url: target = '' } = request;
    seen.push({ method, target, host: request.headers.host, authorization });
    return !password || authorization === `Basic ${Buffer.from(password).toString('base64')}`;
  };
  const forward: http.RequestListener = (request, response) => {
    if (!isLetIn(request)) {
      response.writeHead(407).end();
      return;
    }
    const { pathname, search } = new URL(request.url ?? '');
    const onward = http.request(
      { port, host: '127.0.0.1', path: pathname + search, headers: request.headers },
      reply => {
        response.writeHead(reply.statusCode ?? 0, reply.headers);
        reply.pipe(response);
      }
    );
    request.pipe(onward);
  };
  const server = tls ? https.createServer(tls, forward) : http.createServer(forward);
  server.on('connect', (request, client: Socket) => {
    client.on('error', () => {});
    const code = isLetIn(request) ? status : 407;
    if (code !== 200) {
      client.end(`HTTP/1.1 ${code} No\r\n\r\n`);
      return;
    }
    const onward = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      client.pipe(onward).pipe(client);
    });
    onward.on('error', () => client.destroy());
    client.on('close', () => onward.destroy());
  });
  const proxyPort = await listen(server);
  return { url: `${tls ? 'https' : 'http'}://localhost:${proxyPort}`, seen };
}

const through = (url: string, more: object = {}, network: object = {}) => ({
  network: { proxy: { kind: 'manual', url, ...more }, ...network }
});

describe('a proxy', () => {
  it('gets plain requests whole, and the server gets none of its password', async () => {
    const target = await trap();
    const received: http.IncomingHttpHeaders[] = [];
    const real = await listen(
      http.createServer((request, response) => {
        received.push(request.headers);
        response.end(request.url);
      })
    );
    const proxy = await startProxy(real, { password: 'me:hunter2' });
    const outcome = await engine.send(
      { url: `http://localhost:${target.port}/a?b=1` },
      through(proxy.url, { username: 'me', password: 'hunter2' })
    );
    expect(outcome).toMatchObject({
      kind: 'reply',
      reply: { status: 200, hops: [{ proxy: new URL(proxy.url).host }] }
    });
    expect(JSON.stringify(outcome)).not.toContain(Buffer.from('me:hunter2').toString('base64'));
    expect(proxy.seen).toMatchObject([
      { target: `http://localhost:${target.port}/a?b=1`, host: `localhost:${target.port}` }
    ]);
    expect(received[0].host).toBe(`localhost:${target.port}`);
    expect(target.connections()).toBe(0);
  });

  it('keeps one connection for the messages of NTLM', async () => {
    const { listener, seen } = ntlmListener();
    const proxy = await startProxy(await serveTls(LOCALHOST_CERTIFICATE, listener));
    const outcome = await engine.send(
      { url: 'https://localhost:4433/', auth: NTLM },
      { ...through(proxy.url), baseUrl: 'https://localhost:4433', secrets: NTLM_SECRETS }
    );
    expect(outcome).toMatchObject({ kind: 'reply', reply: { status: 200 } });
    expect(proxy.seen).toHaveLength(1);
    expect(seen.map(({ step }) => step)).toEqual(['negotiate', 'authenticate']);
  });

  it('shows the refusal of an NTLM server that closes the connection behind it', async () => {
    const { listener, seen } = ntlmListener({ closes: true });
    const proxy = await startProxy(await serveTls(LOCALHOST_CERTIFICATE, listener));
    const outcome = await engine.send(
      { url: 'https://localhost:4433/', auth: NTLM },
      { ...through(proxy.url), baseUrl: 'https://localhost:4433', secrets: NTLM_SECRETS }
    );
    expect(outcome).toMatchObject({ kind: 'reply', reply: { status: 401 } });
    expect(proxy.seen).toHaveLength(2);
    expect(seen).toHaveLength(2);
  });

  it.each(['http', 'https'])('carries TLS it cannot read, as an %s proxy', async scheme => {
    const target = await trap();
    const hosts: (string | undefined)[] = [];
    const real = await serveTls(LOCALHOST_CERTIFICATE, (request, response) => {
      hosts.push(request.headers.host);
      response.end('ok');
    });
    const proxy = await startProxy(real, {
      password: 'me:pw',
      tls: scheme === 'https' ? LOCALHOST_CERTIFICATE : undefined
    });
    const outcome = await engine.send(
      { url: `https://localhost:${target.port}/secret-path` },
      through(proxy.url, { username: 'me', password: 'pw' })
    );
    expect(outcome).toMatchObject({
      kind: 'reply',
      reply: { status: 200, tls: { problem: undefined } }
    });
    expect(proxy.seen).toMatchObject([
      { method: 'CONNECT', target: `localhost:${target.port}`, host: `localhost:${target.port}` }
    ]);
    expect(hosts).toEqual([`localhost:${target.port}`]);
    expect(target.connections()).toBe(0);
  });

  it('does not lend its certificate to a plain server behind it', async () => {
    const real = await listen(http.createServer((_request, response) => response.end('ok')));
    const proxy = await startProxy(real, { tls: LOCALHOST_CERTIFICATE });
    const outcome = await engine.send({ url: 'http://api.internal.test/' }, through(proxy.url));
    expect(outcome).toMatchObject({ kind: 'reply', reply: { status: 200 } });
    expect(outcome.kind === 'reply' && outcome.reply.tls).toBeUndefined();
  });

  it.each([
    ['name', 'localhost', LOCALHOST_CERTIFICATE, true],
    ['name', 'localhost', OTHER_CERTIFICATE, false],
    ['address', '127.0.0.1', LOOPBACK_CERTIFICATE, true],
    // Node checks for `localhost` when it is given no name.
    ['address', '127.0.0.1', LOCALHOST_CERTIFICATE, false]
  ])('leaves the check of the %s to Darang (%s)', async (_what, host, certificate, isAccepted) => {
    const proxy = await startProxy(await serveTls(certificate));
    const outcome = await engine.send({ url: `https://${host}:4433/` }, through(proxy.url));
    expect(outcome.kind).toBe(isAccepted ? 'reply' : 'failed');
  });

  it('that refuses, or is not there, is named, and nothing goes around it', async () => {
    const target = await trap();
    const url = `https://localhost:${target.port}/`;
    const locked = await startProxy(target.port, { password: 'me:pw' });
    expect(await engine.send({ url }, through(locked.url))).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('(407)')
    });
    const refusing = await startProxy(target.port, { status: 403 });
    expect(await engine.send({ url }, through(refusing.url))).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('(403)')
    });
    closeServers();
    const again = await trap();
    for (const scheme of ['http', 'https']) {
      expect(
        await engine.send({ url: `${scheme}://localhost:${again.port}/` }, through(refusing.url))
      ).toMatchObject({
        kind: 'failed',
        message: expect.stringContaining(`proxy ${new URL(refusing.url).host}`)
      });
    }
    expect(again.connections()).toBe(0);
  });

  it('is left out for hosts on the list', async () => {
    const url = await serve((_request, response) => response.end('direct'));
    const proxy = await startProxy(1);
    const outcome = await engine.send({ url }, through(proxy.url, { bypass: ['127.0.0.1'] }));
    expect(outcome).toMatchObject({ kind: 'reply', reply: { hops: [{ proxy: undefined }] } });
    expect(proxy.seen).toEqual([]);
  });

  it('ends its connection when the request is cancelled', async () => {
    let closed: () => void = () => {};
    const isClosed = new Promise<void>(resolve => (closed = resolve));
    const connected = new Promise<string>(resolve => {
      const server = http.createServer();
      server.on('connect', (_request, socket: Socket) => {
        socket.on('error', () => {});
        // Only a socket that is read notices its end, and the server keeps its own side open.
        socket.on('end', closed);
        socket.resume();
        resolve('');
      });
      void listen(server).then(port => {
        void engine
          .send({ url: 'https://api.test/' }, through(`http://127.0.0.1:${port}`), { sendId: 'c' })
          .then(({ kind }) => outcomes.push(kind));
      });
    });
    const outcomes: string[] = [];
    await connected;
    await engine.handle({ type: 'cancel', sendId: 'c' });
    await isClosed;
    await expect.poll(() => outcomes).toEqual(['cancelled']);
  });
});

describe('certificates', () => {
  it('checks the one of a proxy also when checks are off, since it gets a password', async () => {
    const target = await trap();
    const proxy = await startProxy(target.port, { tls: OTHER_CERTIFICATE });
    const outcome = await engine.send(
      { url: `http://localhost:${target.port}/` },
      through(proxy.url, { username: 'me', password: 'hunter2' }, { verifiesCertificates: false })
    );
    expect(outcome).toMatchObject({ kind: 'failed', message: expect.stringContaining('proxy') });
    expect(proxy.seen).toEqual([]);
  });

  it('trusts the authority of a CA file, next to the others', async () => {
    const url = `https://localhost:${await serveTls(LOCALHOST_CERTIFICATE)}/`;
    const strict = await startEngine({ roots: [] });
    try {
      expect(await strict.send({ url })).toMatchObject({ kind: 'failed' });
      const caFile = await file('ca.pem', TEST_CA);
      expect(await strict.send({ url }, { network: { caFile } })).toMatchObject({ kind: 'reply' });
      const other = await file('other.pem', OTHER_CERTIFICATE.cert);
      expect(await engine.send({ url }, { network: { caFile: other } })).toMatchObject({
        kind: 'reply'
      });
    } finally {
      await strict.stop();
    }
  });

  it('says what it did not check when checks are off', async () => {
    const url = `https://localhost:${await serveTls(OTHER_CERTIFICATE)}/`;
    expect(await engine.send({ url }, { network: { verifiesCertificates: false } })).toMatchObject({
      kind: 'reply',
      reply: { tls: { problem: expect.any(String) } }
    });
  });

  const clientServer = async (): Promise<string> => {
    const port = await serveTls(
      { ...LOCALHOST_CERTIFICATE, ca: TEST_CA, requestCert: true, rejectUnauthorized: true },
      (request, response) => {
        response.end((request.socket as TLSSocket).getPeerCertificate().subject.CN);
      }
    );
    return `https://localhost:${port}`;
  };

  it('shows a client certificate to the environment’s own server, in each format', async () => {
    const baseUrl = await clientServer();
    const passphrase = 'test-passphrase';
    const locked = createPrivateKey(CLIENT_CERTIFICATE.key)
      .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase })
      .toString();
    const certificateFile = await file('client.pem', CLIENT_CERTIFICATE.cert);
    const both = await file('both.pem', `${CLIENT_CERTIFICATE.cert}\n${CLIENT_CERTIFICATE.key}`);
    const archive = await file('client.p12', Buffer.from(CLIENT_ARCHIVE, 'base64'));
    for (const clientCertificate of [
      { certificateFile, keyFile: await file('client.key', CLIENT_CERTIFICATE.key) },
      { certificateFile, keyFile: await file('locked.key', locked), passphrase },
      { certificateFile: both },
      { certificateFile: archive, passphrase }
    ]) {
      expect(
        await engine.send({ url: baseUrl }, { baseUrl, network: { clientCertificate } })
      ).toMatchObject({ kind: 'reply', reply: { status: 200 } });
    }
    for (const clientCertificate of [
      { certificateFile, keyFile: await file('locked.key', locked), passphrase: 'wrong' },
      { certificateFile: archive, passphrase: 'wrong' },
      { certificateFile }
    ]) {
      expect(
        await engine.send({ url: baseUrl }, { baseUrl, network: { clientCertificate } })
      ).toMatchObject({
        kind: 'failed',
        message: expect.stringContaining('client certificate could not be opened')
      });
    }
  });

  it('keeps the client certificate from other servers', async () => {
    const url = await clientServer();
    const clientCertificate = {
      certificateFile: await file('client.pem', CLIENT_CERTIFICATE.cert),
      keyFile: await file('client.key', CLIENT_CERTIFICATE.key)
    };
    const baseUrl = await serve((_request, response) => {
      response.writeHead(302, { Location: url }).end();
    });
    const environment = { baseUrl, network: { clientCertificate } };
    expect(await engine.send({ url }, environment)).toMatchObject({ kind: 'failed' });
    expect(await engine.send({ url: baseUrl }, environment)).toMatchObject({ kind: 'failed' });
  });

  it('sends nothing when a certificate file is gone', async () => {
    let count = 0;
    const url = await serve((_request, response) => {
      count++;
      response.end();
    });
    const caFile = join(folder, 'gone.pem');
    expect(await engine.send({ url }, { network: { caFile } })).toMatchObject({
      kind: 'failed',
      message: 'The CA file "gone.pem" could not be read: it is not there.'
    });
    const empty = await file('empty.pem', '');
    expect(await engine.send({ url }, { network: { caFile: empty } })).toMatchObject({
      kind: 'failed',
      message: 'The CA file "empty.pem" holds no certificate.'
    });
    expect(count).toBe(0);
  });
});
