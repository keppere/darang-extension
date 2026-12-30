import net from 'net';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type {
  KubeReachability,
  KubeStreamEvent,
  KubeWatchBatch
} from '@ext/kubernetes/shared/types';
import { KubeSessionManager, type KubeWorkerChannel } from './KubeSessionManager';
import { createKubeWorkerHost } from './workerHost';
import { FakeApiServer } from './testing/fakeApiServer';
import { CLOSED_ON_PURPOSE } from '@shared/utils/errors';

/** A worker that runs in this process: the manager and the worker's logic, with no Electron between them. */
function inProcessChannel(): KubeWorkerChannel & { crash(): void } {
  let onMessage: Parameters<KubeWorkerChannel['onMessage']>[0] | undefined;
  let onExit: Parameters<KubeWorkerChannel['onExit']>[0] | undefined;
  const host = createKubeWorkerHost(message => queueMicrotask(() => onMessage?.(message)));
  return {
    post: request => void host.handle(request),
    onMessage: listener => (onMessage = listener),
    onExit: listener => (onExit = listener),
    kill: () => host.close(),
    crash: () => {
      host.close();
      onExit?.(1);
    }
  };
}

let server: FakeApiServer;
let manager: KubeSessionManager;
let delivered: Array<{ ownerId: number; batch: KubeWatchBatch }>;
let streamed: Array<{ ownerId: number; event: KubeStreamEvent }>;
let channels: Array<ReturnType<typeof inProcessChannel>>;

async function setup(options = {}, now?: () => number) {
  server = new FakeApiServer(options);
  await server.start();
  delivered = [];
  streamed = [];
  channels = [];
  manager = new KubeSessionManager(
    () => {
      const channel = inProcessChannel();
      channels.push(channel);
      return channel;
    },
    (ownerId, message) =>
      'streamId' in message
        ? streamed.push({ ownerId, event: message })
        : delivered.push({ ownerId, batch: message }),
    now
  );
}

const pods = { group: '', version: 'v1', resource: 'pods' };
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 20));
  expect(done()).toBe(true);
};

afterEach(async () => {
  manager?.closeAll();
  await server?.stop();
});

describe('KubeSessionManager', () => {
  it('stops waiting for a drain when its progress stream is stopped', async () => {
    await setup();
    server.add('nodes', { metadata: { name: 'n1' }, spec: {} });
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' }, spec: { nodeName: 'n1' } });
    server.evictionLingers.add('a/p1');
    await manager.open('c1', server.kubeconfig());
    const node = { group: '', version: 'v1', resource: 'nodes', name: 'n1' };

    const drain = manager.write(
      'c1',
      7,
      { type: 'drain', ref: node, waitSeconds: 300 },
      'progress-2'
    );
    await until(() =>
      streamed.some(s => s.event.streamId === 'progress-2' && s.event.kind === 'data')
    );
    await manager.stopStream('c1', 7, 'progress-2');
    const result = await drain;
    expect(result.summary).toBe('Cordoned n1: 0 stopped, 1 still stopping.');
  });

  it('reports a change that takes a while to the window that asked, on the id it chose', async () => {
    await setup();
    server.add('nodes', { metadata: { name: 'n1' }, spec: {} });
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' }, spec: { nodeName: 'n1' } });
    await manager.open('c1', server.kubeconfig());
    const node = { group: '', version: 'v1', resource: 'nodes', name: 'n1' };

    const result = await manager.write(
      'c1',
      7,
      { type: 'drain', ref: node, waitSeconds: 5 },
      'progress-1'
    );
    expect(result.summary).toBe('Cordoned n1: 1 stopped.');
    const mine = streamed.filter(s => s.event.streamId === 'progress-1');
    expect(mine.length).toBeGreaterThan(2);
    expect(mine.every(s => s.ownerId === 7)).toBe(true);
    expect(mine.map(s => s.event.kind)).toContain('data');
    expect(mine.at(-1)?.event).toMatchObject({ kind: 'end' });
    // Nothing is left registered for the id.
    streamed.length = 0;
    await manager.write('c1', 7, { type: 'cordon', ref: node, unschedulable: false });
    expect(streamed).toEqual([]);
  });

  it('opens a cluster and answers requests for it', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    await manager.open('c1', server.kubeconfig());

    const connected = await manager.request('c1', 'connect');
    expect(connected.ok).toBe(true);
    const table = await manager.request('c1', 'list', { key: pods });
    expect(table.refs[0]).toMatchObject({ name: 'p1', namespace: 'a' });
    expect((await manager.request('c1', 'discover', {})).length).toBeGreaterThan(5);
  });

  it('keeps clusters apart', async () => {
    await setup();
    const other = new FakeApiServer();
    await other.start();
    try {
      server.add('pods', { metadata: { name: 'in-one', namespace: 'a' } });
      other.add('pods', { metadata: { name: 'in-two', namespace: 'a' } });
      await manager.open('one', server.kubeconfig());
      await manager.open('two', other.kubeconfig());
      expect((await manager.request('one', 'list', { key: pods })).refs[0].name).toBe('in-one');
      expect((await manager.request('two', 'list', { key: pods })).refs[0].name).toBe('in-two');
      expect(channels).toHaveLength(2);
    } finally {
      await other.stop();
    }
  });

  it('refuses a cluster that is not open, and one that was closed', async () => {
    await setup();
    await expect(manager.request('nope', 'namespaces')).rejects.toThrow(/not open/);
    await manager.open('c1', server.kubeconfig());
    manager.close('c1');
    expect(manager.has('c1')).toBe(false);
    await expect(manager.request('c1', 'namespaces')).rejects.toThrow(/not open/);
  });

  it('ends a request cut short by closing the cluster as closed on purpose, not as a failure (UAT G-3)', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    const inFlight = manager.request('c1', 'namespaces');
    manager.closeAll();
    await expect(inFlight).rejects.toMatchObject({ code: CLOSED_ON_PURPOSE });
  });

  it("carries the cluster's errors across with their status", async () => {
    await setup({ forbidden: ['/api/v1/secrets'] });
    await manager.open('c1', server.kubeconfig());
    await expect(
      manager.request('c1', 'list', { key: { group: '', version: 'v1', resource: 'secrets' } })
    ).rejects.toMatchObject({ status: 403 });
  });

  it('routes a watch to the window that asked, and to no other', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    const watchId = await manager.watch('c1', 7, { key: pods });
    await until(() => server.watcherCount === 1);
    server.publishAdded('pods', { metadata: { name: 'p1', namespace: 'a' } });
    await until(() => delivered.length === 1);
    expect(delivered[0].ownerId).toBe(7);
    expect(delivered[0].batch).toMatchObject({ id: 'c1', watchId, kind: 'events' });
  });

  it('stops a watch on request and when its window goes away', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    const first = await manager.watch('c1', 1, { key: pods });
    await until(() => server.watcherCount === 1);
    await manager.unwatch('c1', first);
    await until(() => server.watcherCount === 0);

    await manager.watch('c1', 2, { key: pods });
    await until(() => server.watcherCount === 1);
    manager.dropOwner(2);
    await until(() => server.watcherCount === 0);
  });

  it('tells a watcher when its watch is over, and forgets it', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    server.goneOnNextWatch = true;
    const watchId = await manager.watch('c1', 1, { key: pods, resourceVersion: '1' });
    await until(() => delivered.some(d => d.batch.kind === 'resync'));
    expect(delivered[0].batch.watchId).toBe(watchId);
    // A resynced watch is gone: unwatching it is harmless, and a new one starts clean.
    await manager.unwatch('c1', watchId);
    await manager.watch('c1', 1, { key: pods });
    await until(() => server.watcherCount === 1);
  });

  it('fails what is waiting, and ends every watch, when the worker dies', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    await manager.watch('c1', 5, { key: pods });
    channels[0].crash();
    expect(manager.has('c1')).toBe(false);
    expect(delivered.at(-1)).toMatchObject({ ownerId: 5, batch: { kind: 'ended' } });
    await expect(manager.request('c1', 'namespaces')).rejects.toThrow(/not open/);
  });

  it('replaces a cluster opened again, rather than keeping two workers', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    await manager.open('c1', server.kubeconfig());
    expect(channels).toHaveLength(2);
    expect((await manager.request('c1', 'connect')).ok).toBe(true);
  });
});

describe('logs and shells', () => {
  const pod = { namespace: 'a', name: 'p1' };
  const logs = { container: 'c', follow: true, previous: false, timestamps: false };
  const shell = { container: 'c', command: ['/bin/sh'], cols: 80, rows: 24 };
  const joined = () =>
    streamed
      .map(s => s.event)
      .filter((e): e is Extract<KubeStreamEvent, { kind: 'data' }> => e.kind === 'data')
      .map(e => e.data)
      .join('');

  it('says whether a database tunnel still leads anywhere: live, gone with a reopen, or closed (UAT F-2)', async () => {
    await setup();
    server.add('pods', {
      metadata: { name: 'db', namespace: 'data' },
      spec: { containers: [{ name: 'db', ports: [{ containerPort: 5432 }] }] },
      status: { phase: 'Running' }
    });
    await manager.open('c1', server.kubeconfig());
    const { tunnelId } = await manager.openTunnel('c1', {
      namespace: 'data',
      kind: 'pod',
      name: 'db',
      port: 5432
    });
    expect(manager.tunnelState('c1', tunnelId)).toBe('live');
    await manager.open('c1', server.kubeconfig());
    expect(manager.tunnelState('c1', tunnelId)).toBe('reopened');
    manager.close('c1');
    expect(manager.tunnelState('c1', tunnelId)).toBe('closed');
  });

  it('routes a log to the window that asked, and to no other', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    server.setLog('a', 'p1', 'hello\n');
    await manager.open('c1', server.kubeconfig());
    const streamId = await manager.startStream('c1', 7, { type: 'logs', pod, options: logs });
    await until(() => joined() === 'hello\n');
    expect(streamed.every(s => s.ownerId === 7 && s.event.streamId === streamId)).toBe(true);
    expect(streamed[0].event).toMatchObject({ id: 'c1' });
  });

  it('gives a stream with a sink to the sink and to no window, early events included', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    server.setLog('a', 'p1', 'one\nTwo\n');
    await manager.open('c1', server.kubeconfig());
    const seen: KubeStreamEvent[] = [];
    const streamId = await manager.startStream(
      'c1',
      -1,
      { type: 'logs', pod, options: { ...logs, follow: false } },
      event => seen.push(event)
    );
    await until(() => seen.some(e => e.kind === 'end'));
    expect(
      seen
        .filter((e): e is Extract<KubeStreamEvent, { kind: 'data' }> => e.kind === 'data')
        .map(e => e.data)
        .join('')
    ).toBe('one\nTwo\n');
    expect(seen.every(e => e.streamId === streamId && e.id === 'c1')).toBe(true);
    expect(streamed).toEqual([]);
  });

  it('ends a sink stream with the reason when the worker dies', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    server.setLog('a', 'p1', 'x\n');
    await manager.open('c1', server.kubeconfig());
    const seen: KubeStreamEvent[] = [];
    await manager.startStream('c1', -1, { type: 'logs', pod, options: logs }, e => seen.push(e));
    channels[0].crash();
    await until(() => seen.some(e => e.kind === 'end'));
    expect(streamed).toEqual([]);
  });

  it('lets only the window that opened a shell type into it or close it', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    await manager.open('c1', server.kubeconfig());
    const streamId = await manager.startStream('c1', 7, { type: 'exec', pod, options: shell });
    await until(() => joined().includes('connected'));
    await manager.writeStream('c1', 8, streamId, 'rm -rf /\n');
    await manager.stopStream('c1', 8, streamId);
    await manager.writeStream('c1', 7, streamId, 'ls\n');
    await until(() => joined().includes('ls'));
    expect(server.execs[0].stdin.join('')).toBe('ls\n');
    await manager.stopStream('c1', 7, streamId);
    await until(() => server.execs[0].socket.readyState >= 2);
  });

  it('ends the open shells in their containers before the process of a closed cluster goes', async () => {
    await setup();
    await manager.open('c1', server.kubeconfig());
    await manager.startStream('c1', 7, { type: 'exec', pod, options: shell });
    let isKilled = false;
    let hungUpBeforeKill = false;
    const kill = channels[0].kill;
    channels[0].kill = () => {
      isKilled = true;
      hungUpBeforeKill = server.execs.length === 2;
      kill();
    };
    const closed = manager.closeAll();
    expect(manager.has('c1')).toBe(false);
    expect(isKilled).toBe(false);
    await closed;
    expect(isKilled).toBe(true);
    expect(hungUpBeforeKill).toBe(true);
  });

  it.each(['being closed', 'still opening'])(
    'waits for a shell that is %s when its cluster closes',
    async state => {
      await setup();
      await manager.open('c1', server.kubeconfig());
      const opening = manager.startStream('c1', 7, { type: 'exec', pod, options: shell });
      const settled =
        state === 'being closed'
          ? manager.stopStream('c1', 7, await opening)
          : opening.catch(() => undefined);
      let execsAtKill = 0;
      const kill = channels[0].kill;
      channels[0].kill = () => {
        execsAtKill = server.execs.length;
        kill();
      };
      await manager.closeAll();
      await settled;
      expect(execsAtKill).toBe(2);
    }
  );

  it('does not wait for a shell that could not be opened', async () => {
    await setup({ token: 'right' });
    await manager.open('c1', server.kubeconfig('token: wrong'));
    const refused = manager.startStream('c1', 7, { type: 'exec', pod, options: shell });
    await expect(refused).rejects.toThrow(/Could not open a shell/);
    const post = vi.spyOn(channels[0], 'post');
    await new Promise(r => setTimeout(r, 50));
    await manager.closeAll();
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'streams-stop' }));
  });

  it('closes an idle cluster, but not one with a shell nobody types in or a database tunnel', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let now = 0;
      await setup({}, () => now);
      for (const id of ['idle', 'shell', 'tunnel']) await manager.open(id, server.kubeconfig());
      await manager.startStream('shell', 7, { type: 'exec', pod, options: shell });
      server.add('pods', {
        metadata: { name: 'db', namespace: 'data' },
        spec: { containers: [{ name: 'db', ports: [{ containerPort: 5432 }] }] },
        status: { phase: 'Running' }
      });
      const target = { namespace: 'data', kind: 'pod' as const, name: 'db', port: 5432 };
      const { tunnelId } = await manager.openTunnel('tunnel', target);
      now = 31 * 60_000;
      vi.advanceTimersByTime(60_000);
      expect(['idle', 'shell', 'tunnel'].filter(id => manager.has(id))).toEqual([
        'shell',
        'tunnel'
      ]);
      await manager.closeTunnel('tunnel', tunnelId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a window's streams when it goes away, and ends them when the worker dies", async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    server.setLog('a', 'p1', 'x\n');
    await manager.open('c1', server.kubeconfig());
    await manager.startStream('c1', 2, { type: 'logs', pod, options: logs });
    await until(() => joined() === 'x\n');
    manager.dropOwner(2);
    server.appendLog('a', 'p1', 'after');
    await new Promise(r => setTimeout(r, 80));
    expect(joined()).toBe('x\n');

    streamed = [];
    await manager.startStream('c1', 3, { type: 'logs', pod, options: logs });
    channels[0].crash();
    await until(() => streamed.some(s => s.event.kind === 'end' && s.ownerId === 3));
  });

  it('refuses a shell on a read-only cluster, in the worker, and still reads its logs', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'p1', namespace: 'a' } });
    server.setLog('a', 'p1', 'ok\n');
    await manager.open('c1', server.kubeconfig(), { readOnly: true });
    await expect(
      manager.startStream('c1', 1, { type: 'exec', pod, options: shell })
    ).rejects.toThrow(/read-only/);
    expect(server.execs).toHaveLength(0);
    await manager.startStream('c1', 1, { type: 'logs', pod, options: { ...logs, follow: false } });
    await until(() => joined() === 'ok\n');
  });

  describe('reachability', () => {
    it('request failures reach the tracker (two flip and callback is delivered), success flips back', async () => {
      await setup();
      const deliveredReachability: KubeReachability[] = [];
      manager.setDeliverReachability((_key, state) => deliveredReachability.push(state));

      await manager.open('c1', server.kubeconfig());
      expect(manager.getReachability('c1').ok).toBe(true);

      // 1st connectivity failure (simulate gateway failure 502 on ping or direct request)
      server.pause();
      // Use ping with short timeout
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(true);
      expect(deliveredReachability).toHaveLength(0);

      // 2nd connectivity failure: flips to not ok and callback is delivered
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(false);
      expect(deliveredReachability).toHaveLength(1);
      expect(deliveredReachability[0]).toMatchObject({ id: 'c1', ok: false });

      // Resume server: successful request flips back to ok: true
      server.resume();
      await manager.request('c1', 'ping');
      expect(manager.getReachability('c1').ok).toBe(true);
      expect(deliveredReachability).toHaveLength(2);
      expect(deliveredReachability[1]).toMatchObject({ id: 'c1', ok: true });
    });

    it('only the heartbeat ping proves the cluster is there: an ordinary 404 or success does not', async () => {
      await setup();
      await manager.open('c1', server.kubeconfig());
      server.pause();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(false);

      // The worker answers some requests itself (a kind its discovery lacks is a 404, no network): no evidence.
      server.resume();
      await expect(
        manager.request('c1', 'list', {
          key: { group: '', version: 'v1', resource: 'nosuchkind' }
        } as never)
      ).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(false);

      await manager.request('c1', 'ping');
      expect(manager.getReachability('c1').ok).toBe(true);
    });

    it('a worker that dies from a healthy state marks the cluster not reachable at once', async () => {
      await setup();
      const delivered: KubeReachability[] = [];
      manager.setDeliverReachability((_key, state) => delivered.push(state));
      await manager.open('c1', server.kubeconfig());
      expect(manager.getReachability('c1').ok).toBe(true);
      channels[0].crash();
      expect(manager.getReachability('c1').ok).toBe(false);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toMatchObject({ id: 'c1', ok: false });
    });

    it('worker exit records a failure with reason worker', async () => {
      await setup();
      const deliveredReachability: KubeReachability[] = [];
      manager.setDeliverReachability((_key, state) => deliveredReachability.push(state));

      await manager.open('c1', server.kubeconfig());

      // 1st failure: request fails
      server.pause();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(true);
      expect(deliveredReachability).toHaveLength(0);

      // 2nd failure: worker crashes -> reaches 2 failures, flips to not ok and delivers
      channels[0].crash();
      expect(manager.getReachability('c1').ok).toBe(false);
      expect(deliveredReachability).toHaveLength(1);
      expect(deliveredReachability[0]).toMatchObject({
        id: 'c1',
        ok: false,
        error: 'The process connected to this cluster stopped unexpectedly.'
      });
      server.resume();
    });

    it('ignores prom-* methods from reachability tracking', async () => {
      await setup();
      const deliveredReachability: KubeReachability[] = [];
      manager.setDeliverReachability((_key, state) => deliveredReachability.push(state));

      await manager.open('c1', server.kubeconfig());

      // 1st failure on cluster c1
      server.pause();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      server.resume();
      expect(manager.getReachability('c1').ok).toBe(true);

      // prom-range settles (returns { available: false }). If it were tracked as success,
      // it would reset the failure counter to 0.
      await manager.request('c1', 'prom-range', {
        id: 'c1',
        provider: 'auto',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        target: { kind: 'namespace', namespace: 'default' },
        range: '1h'
      });

      // Because prom-range was ignored, counter is still 1. A 2nd failure flips it!
      server.pause();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(false);
      expect(deliveredReachability).toHaveLength(1);

      server.resume();
    });

    it('close clears tracker and stops heartbeat', async () => {
      await setup();
      await manager.open('c1', server.kubeconfig());

      // Cause a failure flip
      server.pause();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      await expect(manager.request('c1', 'ping', { timeoutMs: 50 })).rejects.toThrow();
      expect(manager.getReachability('c1').ok).toBe(false);

      manager.close('c1');
      // After close, tracker is cleared, cluster returns default ok: true
      expect(manager.getReachability('c1').ok).toBe(true);
      server.resume();
    });
  });
});

describe('forwards when the worker dies (UAT K-21)', () => {
  const target = { namespace: 'shop', kind: 'pod' as const, name: 'web-0' };

  async function withForward() {
    await setup();
    server.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
    await manager.open('c1', server.kubeconfig());
    const opened = await manager.openForward('c1', target, [{ local: 0, remote: 80 }]);
    return { opened, local: opened.pairs[0].local };
  }

  it('keeps a lost forward listed with the reason, and tells the app to open the cluster again', async () => {
    const { opened } = await withForward();
    const lost: string[] = [];
    manager.setOnWorkerLost(key => lost.push(key));

    channels[0].crash();

    expect(lost).toEqual(['c1']);
    expect(manager.hasInterruptedForwards('c1')).toBe(true);
    const listed = await manager.listForwards('c1');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ forwardId: opened.forwardId, target });
    expect(listed[0].problem).toMatch(/stopped unexpectedly/);
  });

  it('puts the forward back on the same port once the cluster is open again', async () => {
    const { opened, local } = await withForward();
    channels[0].crash();

    await manager.open('c1', server.kubeconfig());
    await manager.restoreForwards('c1');

    const listed = await manager.listForwards('c1');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ forwardId: opened.forwardId });
    expect(listed[0].pairs[0].local).toBe(local);
    expect(listed[0].problem).toBeUndefined();
    expect(manager.hasInterruptedForwards('c1')).toBe(false);
  });

  it('says why when the port cannot be taken back, and keeps the forward listed', async () => {
    const { local } = await withForward();
    channels[0].crash();
    const squatter = net.createServer();
    await new Promise<void>(resolve => squatter.listen(local, '127.0.0.1', resolve));
    try {
      await manager.open('c1', server.kubeconfig());
      await manager.restoreForwards('c1');
      const listed = await manager.listForwards('c1');
      expect(listed).toHaveLength(1);
      expect(listed[0].problem).toMatch(/could not be started again/);
    } finally {
      await new Promise(resolve => squatter.close(resolve));
    }
  });

  it('stops listing a lost forward when the person stops it', async () => {
    const { opened } = await withForward();
    channels[0].crash();
    await manager.closeForward('c1', opened.forwardId);
    expect(await manager.listForwards('c1')).toEqual([]);
    expect(manager.hasInterruptedForwards('c1')).toBe(false);
  });

  it('forgets forwards when the cluster is closed on purpose, and does not reopen anything', async () => {
    await withForward();
    const lost: string[] = [];
    manager.setOnWorkerLost(key => lost.push(key));
    manager.close('c1');
    expect(lost).toEqual([]);
    expect(await manager.listForwards('c1')).toEqual([]);
  });

  it('does not bind a port twice when two connects restore at once (review)', async () => {
    const { opened, local } = await withForward();
    channels[0].crash();
    await manager.open('c1', server.kubeconfig());
    await Promise.all([manager.restoreForwards('c1'), manager.restoreForwards('c1')]);
    const listed = await manager.listForwards('c1');
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ forwardId: opened.forwardId });
    expect(listed[0].pairs[0].local).toBe(local);
    expect(listed[0].problem).toBeUndefined();
  });

  it('leaves alone a forward the person stopped while others were being put back (review)', async () => {
    await setup();
    server.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
    await manager.open('c1', server.kubeconfig());
    const a = await manager.openForward('c1', target, [{ local: 0, remote: 80 }]);
    const b = await manager.openForward('c1', target, [{ local: 0, remote: 81 }]);
    channels[0].crash();
    await manager.open('c1', server.kubeconfig());

    const restoring = manager.restoreForwards('c1');
    await manager.closeForward('c1', b.forwardId);
    await restoring;

    const listed = await manager.listForwards('c1');
    expect(listed.map(f => f.forwardId)).toEqual([a.forwardId]);
  });

  it('keeps a lost forward across a reopen that failed, for the next try', async () => {
    await withForward();
    channels[0].crash();
    manager.abandon('c1');
    manager.noteForwardsLost('c1', 'The cluster refused the connection.');
    const listed = await manager.listForwards('c1');
    expect(listed[0].problem).toMatch(/could not be opened again: The cluster refused/);
  });
});
