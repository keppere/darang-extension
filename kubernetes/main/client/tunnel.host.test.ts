import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import net from 'node:net';
import { statSync } from 'node:fs';
import { dirname } from 'node:path';
import { KubeClient } from './KubeClient';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
let client: KubeClient;
let echo: net.Server;
let echoPort: number;
const tunnels: Array<{ close(): void }> = [];
/** The connections the "database" holds open, so a test can drop them. */
const held = new Set<net.Socket>();

beforeEach(async () => {
  server = new FakeApiServer({ token: 'good' });
  await server.start();
  client = new KubeClient({ kubeconfig: server.kubeconfig('token: good') });
  // The "database": answers every line with `db:` and the line.
  echo = net.createServer(socket => {
    held.add(socket);
    socket.on('close', () => held.delete(socket));
    socket.on('data', d => socket.write(`db:${d.toString()}`));
  });
  await new Promise<void>(r => echo.listen(0, '127.0.0.1', r));
  echoPort = (echo.address() as net.AddressInfo).port;

  server.add('pods', {
    metadata: { name: 'db-0', namespace: 'data', labels: { app: 'db' } },
    spec: { containers: [{ name: 'pg', ports: [{ name: 'postgres', containerPort: 5432 }] }] }
  });
  server.add('pods', { metadata: { name: 'db-1', namespace: 'data' } });
  server.add('services', {
    metadata: { name: 'db', namespace: 'data' },
    spec: { ports: [{ name: 'sql', port: 5432, targetPort: 'postgres' }] }
  });
  server.add(
    'endpointslices',
    {
      metadata: {
        name: 'db-abc',
        namespace: 'data',
        labels: { 'kubernetes.io/service-name': 'db' }
      },
      ports: [{ name: 'sql', port: 5432 }],
      endpoints: [
        { conditions: { ready: false }, targetRef: { kind: 'Pod', name: 'db-1' } },
        { conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'db-0' } }
      ]
    },
    'discovery.k8s.io'
  );
  server.forwardTo('data', 'db-0', 5432, echoPort);
});

afterEach(async () => {
  for (const t of tunnels.splice(0)) t.close();
  client.close();
  echo.close();
  await server.stop();
});

const target = { namespace: 'data', kind: 'service' as const, name: 'db', port: 5432 };

/** One request through the tunnel's socket, as a database client would make it. */
function ask(socketPath: string, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once('data', d => {
      socket.end();
      resolve(d.toString());
    });
    socket.on('error', reject);
    socket.write(text);
  });
}

describe('openKubeTunnel', () => {
  it('reaches the ready pod behind a Service, through a private socket', async () => {
    const tunnel = await client.tunnel(target);
    tunnels.push(tunnel);
    expect(await ask(tunnel.socketPath, 'hello')).toBe('db:hello');
    // The unready pod was passed over, and the named target port came from the slice.
    expect(server.forwarded).toEqual(['data/db-0:5432']);
    // Reachable by its owner only.
    if (process.platform !== 'win32') {
      expect(statSync(dirname(tunnel.socketPath)).mode & 0o777).toBe(0o700);
    }
  });

  it('serves several connections at once, each its own forward', async () => {
    const tunnel = await client.tunnel(target);
    tunnels.push(tunnel);
    const answers = await Promise.all(['a', 'b', 'c'].map(t => ask(tunnel.socketPath, t)));
    expect(answers).toEqual(['db:a', 'db:b', 'db:c']);
    expect(server.forwarded).toHaveLength(3);
  });

  it('reaches a pod directly, by number or by the name of its port', async () => {
    for (const port of [5432, 'postgres'] as const) {
      const tunnel = await client.tunnel({ namespace: 'data', kind: 'pod', name: 'db-0', port });
      tunnels.push(tunnel);
      expect(await ask(tunnel.socketPath, 'x')).toBe('db:x');
    }
  });

  it('says what is wrong instead of opening a tunnel to nothing', async () => {
    await expect(client.tunnel({ ...target, name: 'ghost' })).rejects.toMatchObject({
      status: 404
    });
    await expect(client.tunnel({ ...target, port: 9999 })).rejects.toThrow(/no port 9999/);
    await expect(
      client.tunnel({ namespace: 'data', kind: 'pod', name: 'db-0', port: 'nope' })
    ).rejects.toThrow(/no port named nope/);
    server.update('endpointslices', 'data', 'db-abc', o => (o.endpoints = []), 'discovery.k8s.io');
    await expect(client.tunnel(target)).rejects.toThrow(/no ready pod/);
  });

  it('takes a Service that names no target port to mean its own, and a port typed as digits for a number', async () => {
    server.add('services', {
      metadata: { name: 'plain', namespace: 'data' },
      spec: { ports: [{ port: 5432 }] }
    });
    server.add(
      'endpointslices',
      {
        metadata: {
          name: 'plain-abc',
          namespace: 'data',
          labels: { 'kubernetes.io/service-name': 'plain' }
        },
        // A server whose slices do not say what the port comes to.
        ports: [{ name: '' }],
        endpoints: [{ conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'db-0' } }]
      },
      'discovery.k8s.io'
    );
    const tunnel = await client.tunnel({
      namespace: 'data',
      kind: 'service',
      name: 'plain',
      port: ' 5432 '
    });
    tunnels.push(tunnel);
    expect(await ask(tunnel.socketPath, 'x')).toBe('db:x');
  });

  it('tells what the pod said when it could not make the connection', async () => {
    server.forwardTo('data', 'db-0', 5432, 1);
    const problems: string[] = [];
    const tunnel = await client.tunnel(target, m => problems.push(m));
    tunnels.push(tunnel);
    const socket = net.connect(tunnel.socketPath);
    socket.on('error', () => undefined);
    socket.write('hello');
    await new Promise(r => socket.once('close', r));
    await vi.waitFor(() =>
      expect(problems.join('\n')).toMatch(/Nothing is listening on port 5432 in that pod\./)
    );
    expect(problems.join('\n')).not.toMatch(/Kubernetes tunnel:/);
    expect(problems.join('\n')).not.toMatch(/connection refused/);
    // What the pod said is the reason; the generic "closed by the cluster" must not follow it.
    await new Promise(r => setTimeout(r, 200));
    expect(problems.join('\n')).not.toMatch(/closed by the cluster/);
  });

  it('says so when the cluster ends a connection that the client had not, as a stopped pod does', async () => {
    const problems: string[] = [];
    const tunnel = await client.tunnel(target, m => problems.push(m));
    tunnels.push(tunnel);
    const socket = net.connect(tunnel.socketPath);
    socket.on('error', () => undefined);
    socket.write('hello');
    await new Promise(r => socket.once('data', r));
    expect(problems).toEqual([]);
    // The pod goes away under an open connection: what the database driver sees is only that it closed.
    echo.close();
    for (const socket of held) socket.destroy();
    await vi.waitFor(() =>
      expect(problems.join('\n')).toMatch(
        /^The connection to pod db-0 was closed by the cluster \(the pod stopped or was replaced\)\./
      )
    );
    expect(problems.join('\n')).not.toMatch(/Kubernetes tunnel:/);
  });

  it('does not call a connection the client ended a problem', async () => {
    const problems: string[] = [];
    const tunnel = await client.tunnel(target, m => problems.push(m));
    tunnels.push(tunnel);
    expect(await ask(tunnel.socketPath, 'x')).toBe('db:x');
    await new Promise(r => setTimeout(r, 300));
    expect(problems).toEqual([]);
  });

  it('lets go of a forward that finished opening after its client had given up', async () => {
    const tunnel = await client.tunnel(target);
    tunnels.push(tunnel);
    const socket = net.connect(tunnel.socketPath);
    await new Promise(r => socket.once('connect', r));
    socket.destroy();
    // Whatever was made for it is not kept: closing leaves nothing behind.
    await new Promise(r => setTimeout(r, 300));
    tunnel.close();
    await vi.waitFor(() => expect(server.openForwards).toBe(0));
  });

  it('rejects a target that is not a name or a port, before asking the cluster', async () => {
    const before = server.requests.length;
    for (const bad of [
      { ...target, namespace: '../x' },
      { ...target, name: 'A b' },
      { ...target, port: 0 },
      { ...target, port: 70000 },
      { ...target, port: 'Not A Port' },
      { ...target, port: '1234567890123456' },
      { ...target, kind: 'node' as never }
    ]) {
      await expect(client.tunnel(bad)).rejects.toThrow();
    }
    expect(server.requests).toHaveLength(before);
  });

  it('follows the Service to another pod after a rollout, for the next connection', async () => {
    const tunnel = await client.tunnel(target);
    tunnels.push(tunnel);
    expect(await ask(tunnel.socketPath, '1')).toBe('db:1');
    server.update(
      'endpointslices',
      'data',
      'db-abc',
      o =>
        (o.endpoints = [{ conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'db-1' } }]),
      'discovery.k8s.io'
    );
    server.forwardTo('data', 'db-1', 5432, echoPort);
    // New connections look again once the short cache has expired.
    await new Promise(r => setTimeout(r, 3100));
    expect(await ask(tunnel.socketPath, '2')).toBe('db:2');
    expect(server.forwarded.at(-1)).toBe('data/db-1:5432');
  });

  it('closing removes the socket and ends the open connections', async () => {
    const tunnel = await client.tunnel(target);
    const open = net.connect(tunnel.socketPath);
    await new Promise(r => open.once('connect', r));
    const ended = new Promise(r => open.once('close', r));
    tunnel.close();
    await ended;
    await expect(ask(tunnel.socketPath, 'late')).rejects.toBeTruthy();
    tunnel.close(); // twice is harmless
  });
});
