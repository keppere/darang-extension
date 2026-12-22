import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import net from 'node:net';
import { KubeClient } from './KubeClient';
import { checkForward } from './targetCheck';
import { tunnelErrorText } from './tunnel';
import { portPermissionMessage } from './errors';
import type { OpenedForward } from './forward';
import { FakeApiServer } from '../testing/fakeApiServer';

let server: FakeApiServer;
let client: KubeClient;
const echoes: net.Server[] = [];
const forwards: OpenedForward[] = [];
const blockers: net.Server[] = [];

/** A "web server" in the pod that answers every message with its own name and the message. */
async function listener(name: string): Promise<number> {
  const echo = net.createServer(socket =>
    socket.on('data', d => socket.write(`${name}:${d.toString()}`))
  );
  await new Promise<void>(r => echo.listen(0, '127.0.0.1', r));
  echoes.push(echo);
  return (echo.address() as net.AddressInfo).port;
}

const ask = (port: number, text: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('data', d => {
      socket.end();
      resolve(d.toString());
    });
    socket.on('error', reject);
    socket.write(text);
  });

beforeEach(async () => {
  server = new FakeApiServer();
  await server.start();
  client = new KubeClient({ kubeconfig: server.kubeconfig() });
  server.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
  server.forwardTo('shop', 'web-0', 80, await listener('http'));
  server.forwardTo('shop', 'web-0', 9000, await listener('metrics'));
});

afterEach(async () => {
  for (const f of forwards.splice(0)) f.close();
  for (const b of blockers.splice(0)) b.close();
  for (const e of echoes.splice(0)) e.close();
  client.close();
  await server.stop();
});

const target = { namespace: 'shop', kind: 'pod' as const, name: 'web-0' };
const open = async (pairs: Array<{ local: number; remote: number | string }>) => {
  const forward = await client.localForward(target, pairs);
  forwards.push(forward);
  return forward;
};

describe('local forward', () => {
  it('forwards several ports at once, each on its own local port, and reports the ports it bound', async () => {
    const forward = await open([
      { local: 0, remote: 80 },
      { local: 0, remote: 9000 }
    ]);
    expect(forward.pairs).toHaveLength(2);
    expect(forward.pairs.every(p => p.local > 0)).toBe(true);
    expect(await ask(forward.pairs[0].local, 'a')).toBe('http:a');
    expect(await ask(forward.pairs[1].local, 'b')).toBe('metrics:b');
  });

  it('listens on the loopback address only', async () => {
    const forward = await open([{ local: 0, remote: 80 }]);
    const net4 = net.createConnection({ host: '127.0.0.1', port: forward.pairs[0].local });
    await new Promise<void>((resolve, reject) => {
      net4.once('connect', resolve);
      net4.once('error', reject);
    });
    net4.destroy();
    // Bound to 127.0.0.1, not to every interface.
    const probe = net.createServer();
    await expect(
      new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen({ host: '0.0.0.0', port: forward.pairs[0].local }, resolve);
      })
    ).rejects.toThrow();
  });

  it('closes the ones already open when a later port is taken, and names the port', async () => {
    const blocker = net.createServer();
    await new Promise<void>(r => blocker.listen(0, '127.0.0.1', r));
    blockers.push(blocker);
    const taken = (blocker.address() as net.AddressInfo).port;

    // Find a free port for the first pair.
    const probe = net.createServer();
    await new Promise<void>(r => probe.listen(0, '127.0.0.1', r));
    const free = (probe.address() as net.AddressInfo).port;
    await new Promise<void>(r => probe.close(() => r()));

    await expect(
      client.localForward(target, [
        { local: free, remote: 80 },
        { local: taken, remote: 9000 }
      ])
    ).rejects.toThrow(new RegExp(`Port ${taken} on this computer is already in use`));
    // The first listener was closed again: the port can be bound.
    const again = net.createServer();
    await new Promise<void>((resolve, reject) => {
      again.once('error', reject);
      again.listen(free, '127.0.0.1', resolve);
    });
    again.close();
  });

  it('maps EACCES on a privileged local port to administrator rights wording', async () => {
    // Port 80 needs elevated privileges on Linux and macOS (Windows and root can bind it: nothing to assert).
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const bound = net.createServer();
    const canBind = await new Promise<boolean>(resolve => {
      bound.once('error', () => resolve(false));
      bound.listen(80, '127.0.0.1', () => resolve(true));
    });
    if (canBind) {
      bound.close();
      return; // this machine lets an ordinary user open port 80
    }
    await expect(client.localForward(target, [{ local: 80, remote: 80 }])).rejects.toThrow(
      'Port 80 on this computer needs administrator rights. Choose a port above 1024.'
    );
  });

  it('maps simulated EACCES error to administrator rights wording', async () => {
    const tunnelModule = await import('./tunnel');
    const spy = vi.spyOn(tunnelModule, 'openKubeTunnel').mockRejectedValueOnce(
      Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:80'), {
        code: 'EACCES'
      })
    );
    try {
      await expect(client.localForward(target, [{ local: 80, remote: 80 }])).rejects.toThrow(
        'Port 80 on this computer needs administrator rights. Choose a port above 1024.'
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('says why when the cluster refuses the connection to the pod', async () => {
    const refusing = new FakeApiServer({
      forbidden: ['/api/v1/namespaces/shop/pods/web-0/portforward']
    });
    await refusing.start();
    refusing.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
    const other = new KubeClient({ kubeconfig: refusing.kubeconfig() });
    const problems: string[] = [];
    try {
      const forward = await other.localForward(target, [{ local: 0, remote: 80 }], m =>
        problems.push(m)
      );
      forwards.push(forward);
      // The listener opens (a forward is lazy); the first connection is the one that is refused.
      await new Promise<void>(resolve => {
        const socket = net.connect(forward.pairs[0].local, '127.0.0.1');
        socket.on('close', () => resolve());
        socket.on('error', () => undefined);
      });
      await expect.poll(() => problems.length).toBeGreaterThan(0);
      expect(problems[0]).toMatch(/^Not allowed \(403\)/);
      expect(problems[0]).toContain('may not forward ports');
      expect(problems[0]).not.toContain('Kubernetes tunnel:');
      expect(problems[0]).not.toContain('Unexpected server response');
    } finally {
      other.close();
      await refusing.stop();
    }
  });

  it('words a refused upgrade like the rest of the app', () => {
    expect(tunnelErrorText(new Error('Unexpected server response: 403'))).toMatch(
      /^Not allowed \(403\)\. This login may not forward ports/
    );
    expect(tunnelErrorText(new Error('Unexpected server response: 401'))).toContain('401');
    expect(tunnelErrorText(new Error('boom'))).toBe('boom');
  });

  it('stops listening when closed', async () => {
    const forward = await open([{ local: 0, remote: 80 }]);
    const port = forward.pairs[0].local;
    forward.close();
    await expect(ask(port, 'x')).rejects.toThrow();
  });
});

describe('checkForward', () => {
  it('accepts pairs with local 0 and a named remote port', () => {
    expect(() =>
      checkForward({ ...target }, [
        { local: 0, remote: 'http' },
        { local: 8080, remote: '80' }
      ])
    ).not.toThrow();
  });

  it('refuses what is not a forward', () => {
    expect(() => checkForward(target, [])).toThrow(/Choose a port/);
    expect(() => checkForward(target, [{ local: -1, remote: 80 }])).toThrow(/not a local port/);
    expect(() => checkForward(target, [{ local: 70000, remote: 80 }])).toThrow(/not a local port/);
    expect(() => checkForward(target, [{ local: 1.5, remote: 80 }])).toThrow(/not a local port/);
    expect(() =>
      checkForward(target, [
        { local: 8080, remote: 80 },
        { local: 8080, remote: 81 }
      ])
    ).toThrow(/used twice/);
    expect(() => checkForward(target, [{ local: 0, remote: 0 }])).toThrow(/not a port/);
    expect(() => checkForward({ ...target, name: 'Bad Name' }, [{ local: 0, remote: 80 }])).toThrow(
      /Service or pod/
    );
    const many = Array.from({ length: 17 }, (_, i) => ({ local: 0, remote: 80 + i }));
    expect(() => checkForward(target, many)).toThrow(/At most 16/);
  });
});

describe('portPermissionMessage', () => {
  it('advises a port above 1024 only for a privileged port', () => {
    expect(portPermissionMessage(80)).toBe(
      'Port 80 on this computer needs administrator rights. Choose a port above 1024.'
    );
    expect(portPermissionMessage(8080)).not.toContain('above 1024');
    expect(portPermissionMessage(8080)).toContain('8080');
    expect(portPermissionMessage(0)).not.toContain('above 1024');
  });
});
