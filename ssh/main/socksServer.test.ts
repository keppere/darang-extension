import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  connect as netConnect,
  createServer as netServer,
  type AddressInfo,
  type Socket
} from 'net';
import { Duplex, PassThrough } from 'stream';
import { createSocksServer, type SocksServerInstance } from './socksServer';

let instances: SocksServerInstance[] = [];
let rawServers: ReturnType<typeof netServer>[] = [];

afterEach(() => {
  for (const inst of instances) inst.close();
  for (const s of rawServers) s.close();
  instances = [];
  rawServers = [];
});

async function freePort(): Promise<number> {
  const probe = netServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

/** Helper: complete SOCKS5 greeting (no auth) and return socket */
function connectAndGreet(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = netConnect(port, '127.0.0.1', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00])); // SOCKS5, 1 method: NO AUTH
    });
    sock.once('error', reject);
    sock.once('data', data => {
      expect(data).toEqual(Buffer.from([0x05, 0x00])); // SOCKS5, NO AUTH ACCEPTED
      resolve(sock);
    });
  });
}

describe('socksServer', () => {
  it('connects to an IPv4 target and bridges data', async () => {
    const port = await freePort();
    let targetReceived: { host: string; port: number } | null = null;

    const server = createSocksServer({
      port,
      onConnect: (_socket, target, cb) => {
        targetReceived = target;
        const upstream = new PassThrough();
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = await connectAndGreet(port);

    // Send CONNECT to 127.0.0.1:9000 (0x2328)
    const req = Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x23, 0x28]);
    client.write(req);

    const reply = await new Promise<Buffer>(resolve => client.once('data', resolve));
    expect(reply).toEqual(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    expect(targetReceived).toEqual({ host: '127.0.0.1', port: 9000 });

    // Send payload and receive echo
    client.write('hello socks');
    const echo = await new Promise<Buffer>(resolve => client.once('data', resolve));
    expect(echo.toString()).toBe('hello socks');

    client.destroy();
  });

  it('connects to a domain name target without local resolution', async () => {
    const port = await freePort();
    let targetReceived: { host: string; port: number } | null = null;

    const server = createSocksServer({
      port,
      onConnect: (_socket, target, cb) => {
        targetReceived = target;
        const upstream = new PassThrough();
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = await connectAndGreet(port);

    // CONNECT to db.internal.vpc:5432 (0x1538)
    const domain = 'db.internal.vpc';
    const domainBuf = Buffer.from(domain, 'utf8');
    const req = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, domainBuf.length]),
      domainBuf,
      Buffer.from([0x15, 0x38])
    ]);
    client.write(req);

    const reply = await new Promise<Buffer>(resolve => client.once('data', resolve));
    expect(reply[1]).toBe(0x00); // success
    expect(targetReceived).toEqual({ host: 'db.internal.vpc', port: 5432 });

    client.destroy();
  });

  it('connects to an IPv6 target', async () => {
    const port = await freePort();
    let targetReceived: { host: string; port: number } | null = null;

    const server = createSocksServer({
      port,
      onConnect: (_socket, target, cb) => {
        targetReceived = target;
        const upstream = new PassThrough();
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = await connectAndGreet(port);

    // CONNECT to ::1 (16 bytes: 15 zeros and 1) port 3306 (0x0cea)
    const ipv6 = Buffer.alloc(16, 0);
    ipv6[15] = 1;
    const req = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x04]),
      ipv6,
      Buffer.from([0x0c, 0xea])
    ]);
    client.write(req);

    const reply = await new Promise<Buffer>(resolve => client.once('data', resolve));
    expect(reply[1]).toBe(0x00);
    expect(targetReceived).toEqual({ host: '0:0:0:0:0:0:0:1', port: 3306 });

    client.destroy();
  });

  it('refuses BIND and UDP ASSOCIATE commands with 0x07', async () => {
    const port = await freePort();
    const server = createSocksServer({
      port,
      onConnect: () => {}
    });
    instances.push(server);

    // Test BIND (CMD 0x02)
    {
      const client = await connectAndGreet(port);
      const req = Buffer.from([0x05, 0x02, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]);
      client.write(req);

      const reply = await new Promise<Buffer>(resolve => client.once('data', resolve));
      expect(reply[1]).toBe(0x07); // Command not supported
      await new Promise(resolve => client.once('close', resolve));
    }

    // Test UDP ASSOCIATE (CMD 0x03)
    {
      const client = await connectAndGreet(port);
      const req = Buffer.from([0x05, 0x03, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]);
      client.write(req);

      const reply = await new Promise<Buffer>(resolve => client.once('data', resolve));
      expect(reply[1]).toBe(0x07); // Command not supported
      await new Promise(resolve => client.once('close', resolve));
    }
  });

  it('handles request fragmented byte by byte', async () => {
    const port = await freePort();
    let targetReceived: { host: string; port: number } | null = null;

    const server = createSocksServer({
      port,
      onConnect: (_socket, target, cb) => {
        targetReceived = target;
        const upstream = new PassThrough();
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = netConnect(port, '127.0.0.1');
    const received: Buffer[] = [];
    client.on('data', chunk => received.push(chunk));

    // Greeting: 0x05, 0x01, 0x00
    const fullPayload = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00]),
      // CONNECT domain "example.com" port 80
      Buffer.from([0x05, 0x01, 0x00, 0x03, 11]),
      Buffer.from('example.com', 'utf8'),
      Buffer.from([0x00, 0x50])
    ]);

    for (const byte of fullPayload) {
      client.write(Buffer.from([byte]));
      await new Promise(r => setTimeout(r, 2));
    }

    await vi.waitFor(() => {
      const all = Buffer.concat(received);
      expect(all.length).toBeGreaterThanOrEqual(12); // 2 bytes greeting reply + 10 bytes connect reply
    });

    const all = Buffer.concat(received);
    expect(all.subarray(0, 2)).toEqual(Buffer.from([0x05, 0x00]));
    expect(all.subarray(2, 4)).toEqual(Buffer.from([0x05, 0x00]));
    expect(targetReceived).toEqual({ host: 'example.com', port: 80 });

    client.destroy();
  });

  it('destroys socket when request buffer exceeds 512 bytes', async () => {
    const port = await freePort();
    const server = createSocksServer({
      port,
      onConnect: () => {}
    });
    instances.push(server);

    const client = netConnect(port, '127.0.0.1');
    await new Promise(r => client.once('connect', r));

    // Write 513 bytes of garbage
    const bigBuf = Buffer.alloc(513, 0x05);
    client.write(bigBuf);

    await new Promise(resolve => client.once('close', resolve));
    expect(client.destroyed).toBe(true);
  });

  it('handshake timeout fires and is CLEARED after CONNECT', async () => {
    const port = await freePort();
    const server = createSocksServer({
      port,
      handshakeTimeoutMs: 50,
      onConnect: (_socket, _target, cb) => {
        const upstream = new PassThrough();
        cb(null, upstream);
      }
    });
    instances.push(server);

    // 1. Unresponsive client times out
    const idleClient = netConnect(port, '127.0.0.1');
    await new Promise(r => idleClient.once('connect', r));
    await new Promise(r => idleClient.once('close', r));
    expect(idleClient.destroyed).toBe(true);

    // 2. Client that completes CONNECT survives past the timeout
    const activeClient = await connectAndGreet(port);
    const req = Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x00, 0x50]);
    activeClient.write(req);

    const reply = await new Promise<Buffer>(r => activeClient.once('data', r));
    expect(reply[1]).toBe(0x00);

    // Wait 100ms (twice the 50ms handshake timeout)
    await new Promise(r => setTimeout(r, 100));
    expect(activeClient.destroyed).toBe(false);

    // Transfer works
    activeClient.write('still alive');
    const echo = await new Promise<Buffer>(r => activeClient.once('data', r));
    expect(echo.toString()).toBe('still alive');

    activeClient.destroy();
  });

  it('the handshake deadline is absolute: trickling bytes does not extend it', async () => {
    const port = await freePort();
    const server = createSocksServer({
      port,
      handshakeTimeoutMs: 120,
      onConnect: (_socket, _target, cb) => cb(null, new PassThrough())
    });
    instances.push(server);

    const client = netConnect(port, '127.0.0.1');
    await new Promise(r => client.once('connect', r));
    // One valid-looking greeting byte every 40 ms: an inactivity timer would never fire.
    const trickle = setInterval(() => {
      if (!client.destroyed) client.write(Buffer.from([0x05]));
    }, 40);
    const started = Date.now();
    await new Promise(r => client.once('close', r));
    clearInterval(trickle);
    expect(Date.now() - started).toBeLessThan(600);
    expect(client.destroyed).toBe(true);
  });

  it('enforces concurrency cap', async () => {
    const port = await freePort();
    const server = createSocksServer({
      port,
      maxConnections: 2,
      onConnect: (_socket, _target, cb) => {
        cb(null, new PassThrough());
      }
    });
    instances.push(server);

    const c1 = await connectAndGreet(port);
    const c2 = await connectAndGreet(port);

    // 3rd client should be immediately rejected/destroyed
    const c3 = netConnect(port, '127.0.0.1');
    await new Promise(r => c3.once('close', r));
    expect(c3.destroyed).toBe(true);

    // Closing c1 allows a new client
    c1.destroy();
    await vi.waitFor(() => expect(server.sockets.size).toBe(1));

    const c4 = await connectAndGreet(port);
    expect(c4.destroyed).toBe(false);

    c2.destroy();
    c4.destroy();
  });

  it('half-close delivers the response', async () => {
    // Upstream server: reads until EOF, then replies and closes
    const upstream = netServer({ allowHalfOpen: true }, sock => {
      let buf = '';
      sock.on('data', d => {
        buf += d.toString();
      });
      sock.on('end', () => {
        sock.write(`RESPONSE TO: ${buf}`);
        sock.end();
      });
    });
    rawServers.push(upstream);
    await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const socksPort = await freePort();
    const server = createSocksServer({
      port: socksPort,
      onConnect: (_socket, _target, cb) => {
        const up = netConnect({ port: upstreamPort, host: '127.0.0.1', allowHalfOpen: true });
        up.on('connect', () => cb(null, up));
        up.on('error', err => cb(err));
      }
    });
    instances.push(server);

    const client = await connectAndGreet(socksPort);
    const req = Buffer.from([
      0x05,
      0x01,
      0x00,
      0x01,
      127,
      0,
      0,
      1,
      (upstreamPort >> 8) & 0xff,
      upstreamPort & 0xff
    ]);
    client.write(req);

    const reply = await new Promise<Buffer>(r => client.once('data', r));
    expect(reply[1]).toBe(0x00);

    // Client sends request and performs HALF-CLOSE (FIN)
    let responseText = '';
    client.on('data', d => {
      responseText += d.toString();
    });

    await new Promise<void>(resolve => {
      client.on('end', () => resolve());
      client.end('payload with half-close');
    });

    expect(responseText).toBe('RESPONSE TO: payload with half-close');
    client.destroy();
  });

  it('pipelined payload: a single 700-byte packet with greeting, CONNECT and 600 bytes of payload reaches upstream intact', async () => {
    let receivedPayload = Buffer.alloc(0);
    const upstream = new PassThrough();
    upstream.on('data', chunk => {
      receivedPayload = Buffer.concat([receivedPayload, chunk]);
    });

    const socksPort = await freePort();
    const server = createSocksServer({
      port: socksPort,
      onConnect: (_socket, _target, cb) => {
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = netConnect(socksPort, '127.0.0.1');
    await new Promise<void>(r => client.on('connect', r));

    const greeting = Buffer.from([0x05, 0x01, 0x00]);
    const connectReq = Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]); // port 8080
    const earlyPayload = Buffer.alloc(600, 0x42); // 600 bytes of 'B'
    const combinedPacket = Buffer.concat([greeting, connectReq, earlyPayload]); // 713 bytes total

    client.write(combinedPacket);

    // Wait for the upstream to receive all 600 bytes of early payload
    await vi.waitFor(
      () => {
        expect(receivedPayload.length).toBe(600);
      },
      { timeout: 2000 }
    );

    expect(receivedPayload.equals(earlyPayload)).toBe(true);
    client.destroy();
  });

  it('bridgeStreams: upstream writes 1 MB then ends/closes immediately while client reads slowly', async () => {
    const ONE_MB = 1024 * 1024;
    const payload = Buffer.alloc(ONE_MB, 0x61);
    const upstream = new PassThrough();

    const socksPort = await freePort();
    const server = createSocksServer({
      port: socksPort,
      onConnect: (_socket, _target, cb) => {
        cb(null, upstream);
      }
    });
    instances.push(server);

    const client = await connectAndGreet(socksPort);
    const req = Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]);
    client.write(req);
    const reply = await new Promise<Buffer>(r => client.once('data', r));
    expect(reply[1]).toBe(0x00);

    // Pause client socket reading to simulate a slow reader
    client.pause();

    // Upstream writes 1 MB, ends and destroys/closes immediately
    upstream.write(payload);
    upstream.end();
    upstream.destroy();

    let received = Buffer.alloc(0);
    client.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
    });

    await new Promise(r => setTimeout(r, 60));
    client.resume();

    await new Promise<void>(resolve => {
      client.on('end', () => resolve());
      client.on('close', () => resolve());
    });

    expect(received.length).toBe(ONE_MB);
    expect(received.equals(payload)).toBe(true);
    client.destroy();
  });

  describe('bridgeStreams lifetime', () => {
    async function socketPair(): Promise<{ client: Socket; served: Socket }> {
      const srv = netServer({ allowHalfOpen: true });
      rawServers.push(srv);
      await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
      const served = new Promise<Socket>(resolve => srv.once('connection', resolve));
      const client = netConnect({
        port: (srv.address() as AddressInfo).port,
        host: '127.0.0.1',
        allowHalfOpen: true
      });
      return { client, served: await served };
    }

    it('closes the upstream when the client left while it was opening', async () => {
      const { bridgeStreams } = await import('./socksServer');
      const { client, served } = await socketPair();
      served.destroy();
      await new Promise(resolve => served.once('close', resolve));
      const upstream = new Duplex({ read() {}, write: (_c, _e, cb) => cb() });
      let isDone = false;
      bridgeStreams(served, upstream, () => (isDone = true));
      expect(upstream.destroyed).toBe(true);
      expect(isDone).toBe(true);
      client.destroy();
    });

    it('keeps relaying a slow upstream reply after the client half-closed (no fixed timer)', async () => {
      const { bridgeStreams } = await import('./socksServer');
      const { client, served } = await socketPair();
      // Like an SSH channel: ending the write side does not end the read side.
      const upstream = new Duplex({
        read() {},
        write(_c, _e, cb) {
          cb();
        }
      });
      bridgeStreams(served, upstream, undefined, 50); // 50 ms "safety" window

      let received = '';
      client.on('data', c => (received += c.toString()));
      client.end(); // request sent, FIN
      await new Promise(r => setTimeout(r, 200)); // far past the safety window
      expect(served.destroyed).toBe(false);

      upstream.push('late reply');
      upstream.push(null);
      await new Promise<void>(resolve => client.once('close', () => resolve()));
      expect(received).toBe('late reply');
    });

    it('destroys the upstream at once when the client socket closes', async () => {
      const { bridgeStreams } = await import('./socksServer');
      const { client, served } = await socketPair();
      const upstream = new PassThrough();
      bridgeStreams(served, upstream);

      client.destroy();
      await new Promise(r => setTimeout(r, 50));
      expect(upstream.destroyed).toBe(true);
    });
  });

  it('with port 0 both loopback families listen on the same ephemeral port', async () => {
    const server = createSocksServer({ port: 0, onConnect: () => {} });
    instances.push(server);
    await new Promise(r => setTimeout(r, 100));
    const ports = server.servers
      .filter(s => s.listening)
      .map(s => (s.address() as AddressInfo).port);
    expect(ports.length).toBeGreaterThan(0);
    expect(new Set(ports).size).toBe(1);
  });
});
