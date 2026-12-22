import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { createKubeWorkerHost } from './workerHost';
import type { KubeWorkerMessage, KubeWorkerResponse } from './workerProtocol';

/** The answer the worker gave to request `id`, if it has. */
function responseTo(messages: KubeWorkerMessage[], id: number): KubeWorkerResponse | undefined {
  return messages.find((m): m is KubeWorkerResponse => 'id' in m && m.id === id);
}
import { FakeApiServer } from './testing/fakeApiServer';

let server: FakeApiServer;

afterEach(async () => {
  await server?.stop();
});

async function setup() {
  server = new FakeApiServer();
  await server.start();
  const host = createKubeWorkerHost(() => undefined);
  await host.handle({ id: 1, method: 'open', params: { kubeconfig: server.kubeconfig() } });
  return { host };
}

const key = { group: '', version: 'v1', resource: 'pods' };
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 20));
  expect(done()).toBe(true);
};

describe('worker host', () => {
  it('stops a watch that was asked to stop while it was still starting', async () => {
    const { host } = await setup();
    // `watch-start` waits for discovery; the stop arrives before it can finish.
    await Promise.all([
      host.handle({ id: 2, method: 'watch-start', params: { watchId: 'w', key } }),
      host.handle({ id: 3, method: 'watch-stop', params: { watchId: 'w' } })
    ]);
    await new Promise(r => setTimeout(r, 150));
    expect(server.watcherCount).toBe(0);
    host.close();
  });

  it('runs a normal watch and stops it on request', async () => {
    const { host } = await setup();
    await host.handle({ id: 2, method: 'watch-start', params: { watchId: 'w', key } });
    await until(() => server.watcherCount === 1);
    await host.handle({ id: 3, method: 'watch-stop', params: { watchId: 'w' } });
    await until(() => server.watcherCount === 0);
    host.close();
  });

  it('lists what a forward was told by the cluster, so the Forwards tab can show it', async () => {
    server = new FakeApiServer({ forbidden: ['/api/v1/namespaces/shop/pods/web-0/portforward'] });
    await server.start();
    server.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
    const replies = new Map<number, unknown>();
    const host = createKubeWorkerHost(message => {
      if ('id' in message && 'ok' in message && message.ok) replies.set(message.id, message.result);
    });
    await host.handle({ id: 1, method: 'open', params: { kubeconfig: server.kubeconfig() } });
    await host.handle({
      id: 2,
      method: 'forward-open',
      params: {
        forwardId: 'f1',
        target: { namespace: 'shop', kind: 'pod', name: 'web-0' },
        pairs: [{ local: 0, remote: 80 }]
      }
    });
    const [{ local }] = (replies.get(2) as { pairs: Array<{ local: number }> }).pairs;
    await host.handle({ id: 3, method: 'forward-list' });
    expect((replies.get(3) as Array<{ problem?: string }>)[0].problem).toBeUndefined();
    await new Promise<void>(resolve => {
      const socket = net.connect(local, '127.0.0.1');
      socket.on('close', () => resolve());
      socket.on('error', () => undefined);
    });
    let listed: Array<{ problem?: string }> = [];
    for (let id = 10; id < 110 && !listed[0]?.problem; id++) {
      await host.handle({ id, method: 'forward-list' });
      listed = replies.get(id) as typeof listed;
      if (!listed[0]?.problem) await new Promise(r => setTimeout(r, 20));
    }
    expect(listed[0].problem).toMatch(/Not allowed \(403\)/);
    await host.handle({ id: 5, method: 'forward-close', params: { forwardId: 'f1' } });
    host.close();
  });

  describe('ping', () => {
    it('returns ok on successful HTTP answer', async () => {
      const { host } = await setup();
      const messages: KubeWorkerMessage[] = [];
      const replyHost = createKubeWorkerHost(m => messages.push(m));
      await replyHost.handle({
        id: 1,
        method: 'open',
        params: { kubeconfig: server.kubeconfig() }
      });
      await replyHost.handle({ id: 2, method: 'ping' });
      expect(responseTo(messages, 2)).toEqual({ id: 2, ok: true, result: undefined });
      replyHost.close();
      host.close();
    });

    it('returns ok on 401 Unauthorized (the cluster answered)', async () => {
      server = new FakeApiServer({ token: 'required-secret-token' });
      await server.start();
      const messages: KubeWorkerMessage[] = [];
      const replyHost = createKubeWorkerHost(m => messages.push(m));
      // Kubeconfig with wrong token causes server to answer 401
      await replyHost.handle({
        id: 1,
        method: 'open',
        params: { kubeconfig: server.kubeconfig('token: wrong-token') }
      });
      await replyHost.handle({ id: 2, method: 'ping' });
      expect(responseTo(messages, 2)).toEqual({ id: 2, ok: true, result: undefined });
      replyHost.close();
    });

    it('aborts at its timeout when server is paused', async () => {
      const { host } = await setup();
      server.pause();
      const messages: KubeWorkerMessage[] = [];
      const replyHost = createKubeWorkerHost(m => messages.push(m));
      await replyHost.handle({
        id: 1,
        method: 'open',
        params: { kubeconfig: server.kubeconfig() }
      });

      // Injected short timeout: 50 ms
      await replyHost.handle({ id: 2, method: 'ping', params: { timeoutMs: 50 } });
      const reply = responseTo(messages, 2);
      expect(reply?.ok).toBe(false);
      expect(reply && !reply.ok ? reply.error.reason : undefined).toBe('ETIMEDOUT');

      server.resume();
      replyHost.close();
      host.close();
    });
  });
});
