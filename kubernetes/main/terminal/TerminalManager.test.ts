import { describe, it, expect, vi, afterEach } from 'vitest';
import { TerminalManager } from './TerminalManager';
import type { PtyHost } from '@host/main/terminal';
import type { PtyWorkerMessage, PtyWorkerRequest } from '@host/main/terminal';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';

/** Creates a fake PtyHost that captures requests and exposes triggerEvent. */
function makeFakeHost() {
  const sent: PtyWorkerRequest[] = [];
  const listeners = new Map<string, (msg: PtyWorkerMessage) => void>();

  const host: PtyHost = {
    spawn(req, listener) {
      sent.push(req);
      listeners.set(req.id, listener);
    },
    send(msg) {
      sent.push(msg);
    },
    removeListener(id) {
      listeners.delete(id);
    },
    kill: vi.fn()
  };

  function trigger(msg: PtyWorkerMessage) {
    listeners.get(msg.id)?.(msg);
  }

  return { host, sent, trigger };
}

describe('TerminalManager', () => {
  let deliveredEvents: KubeStreamEvent[] = [];

  function deliver(_ownerId: number, event: KubeStreamEvent) {
    deliveredEvents.push(event);
  }

  afterEach(() => {
    deliveredEvents = [];
    vi.useRealTimers();
  });

  function makeManager(overrides?: { existsFn?: (p: string) => boolean }) {
    const { host, sent, trigger } = makeFakeHost();
    const manager = new TerminalManager(
      host,
      deliver,
      undefined, // use real chooseShell
      overrides?.existsFn ?? (() => true) // default: all paths exist
    );
    return { host, sent, trigger, manager };
  }

  it('open resolves with the streamId after spawned', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();

    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;
    expect(streamId).toBe(spawnReq.id);
  });

  it('open rejects when the worker reports an error', async () => {
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'error', id: spawnReq.id, message: 'pty failed' });
    await expect(p).rejects.toThrow('pty failed');
  });

  it('owns() returns true for the owner, false for another', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    expect(manager.owns(1, streamId)).toBe(true);
    expect(manager.owns(2, streamId)).toBe(false);
    expect(manager.owns(1, 'other-id')).toBe(false);
  });

  it('ignores write() from a different owner', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    const before = sent.length;
    manager.write(2, streamId, 'hello'); // wrong owner
    expect(sent.length).toBe(before); // no write sent
  });

  it('cuts write data at 1 MiB', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    const big = 'x'.repeat(2 * 1024 * 1024);
    manager.write(1, streamId, big);
    const writeMsg = sent.find(m => m.type === 'write' && m.id === streamId) as
      Extract<PtyWorkerRequest, { type: 'write' }> | undefined;
    expect(writeMsg).toBeDefined();
    expect(writeMsg!.data.length).toBe(1024 * 1024);
  });

  it('clamps resize dimensions to [1, 500]', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    manager.resize(1, streamId, 0, 9999);
    const resizeMsg = sent.find(m => m.type === 'resize') as
      Extract<PtyWorkerRequest, { type: 'resize' }> | undefined;
    expect(resizeMsg!.cols).toBe(1);
    expect(resizeMsg!.rows).toBe(500);
  });

  it('delivers coalesced data to owner window', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(42, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    trigger({ type: 'data', id: streamId, data: 'hello' });
    trigger({ type: 'data', id: streamId, data: ' world' });
    expect(deliveredEvents.filter(e => e.kind === 'data')).toHaveLength(0); // not yet

    // Advance timers by 16 ms to trigger flush.
    vi.advanceTimersByTime(16);
    const dataEvents = deliveredEvents.filter(e => e.kind === 'data') as Extract<
      KubeStreamEvent,
      { kind: 'data' }
    >[];
    expect(dataEvents).toHaveLength(1);
    expect(dataEvents[0].data).toBe('hello world');
    expect(dataEvents[0].id).toBe('c1'); // clusterId
    expect(dataEvents[0].streamId).toBe(streamId);
  });

  it('delivers end event with exitCode on terminal exit', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    trigger({ type: 'exit', id: streamId, exitCode: 0 });

    const endEvents = deliveredEvents.filter(e => e.kind === 'end');
    expect(endEvents).toHaveLength(1);
    expect((endEvents[0] as Extract<KubeStreamEvent, { kind: 'end' }>).exitCode).toBe(0);
    expect(manager.owns(1, streamId)).toBe(false); // cleaned up
  });

  it('enforces the 8 terminals per window cap', async () => {
    vi.useFakeTimers();
    const allSent: PtyWorkerRequest[] = [];
    const fakeHost: PtyHost = {
      spawn(req, listener) {
        allSent.push(req);
        // Immediately confirm spawn.
        listener({ type: 'spawned', id: req.id });
      },
      send: vi.fn(),
      removeListener: vi.fn(),
      kill: vi.fn()
    };
    const manager = new TerminalManager(fakeHost, deliver);

    const opens = Array.from({ length: 8 }, (_, i) =>
      manager.open(1, `c${i}`, `Cluster${i}`, 'kc', { cols: 80, rows: 24 })
    );
    await Promise.all(opens);

    await expect(manager.open(1, 'c8', 'Cluster8', 'kc', { cols: 80, rows: 24 })).rejects.toThrow(
      'Too many terminals'
    );
  });

  it("closeForCluster kills only that cluster's terminals", async () => {
    vi.useFakeTimers();
    const killsSent: PtyWorkerRequest[] = [];
    const fakeHost: PtyHost = {
      spawn(req, listener) {
        listener({ type: 'spawned', id: req.id });
      },
      send(msg) {
        killsSent.push(msg);
      },
      removeListener: vi.fn(),
      kill: vi.fn()
    };
    const manager = new TerminalManager(fakeHost, deliver);

    const [id1, id2, id3] = await Promise.all([
      manager.open(1, 'cluster-A', 'A', 'kc', { cols: 80, rows: 24 }),
      manager.open(1, 'cluster-B', 'B', 'kc', { cols: 80, rows: 24 }),
      manager.open(1, 'cluster-A', 'A', 'kc', { cols: 80, rows: 24 })
    ]);

    killsSent.length = 0; // clear spawn-related sends
    manager.closeForCluster('cluster-A');

    const kills = killsSent.filter(m => m.type === 'kill');
    const killedIds = kills.map(m => (m as Extract<PtyWorkerRequest, { type: 'kill' }>).id);
    expect(killedIds).toContain(id1);
    expect(killedIds).toContain(id3);
    expect(killedIds).not.toContain(id2);
  });

  it('delivers end(reason=crashed) when a worker crash sends exit(-1)', async () => {
    vi.useFakeTimers();
    let capturedListener: ((msg: PtyWorkerMessage) => void) | undefined;
    const fakeHost: PtyHost = {
      spawn(req, listener) {
        capturedListener = listener;
        listener({ type: 'spawned', id: req.id });
      },
      send: vi.fn(),
      removeListener: vi.fn(),
      kill: vi.fn()
    };
    const manager = new TerminalManager(fakeHost, deliver);

    const streamId = await manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });

    // Simulate a worker crash (-1 exit code, as ptyHost would generate).
    capturedListener!({ type: 'exit', id: streamId, exitCode: -1, signal: undefined });

    const endEvents = deliveredEvents.filter(e => e.kind === 'end') as Extract<
      KubeStreamEvent,
      { kind: 'end' }
    >[];
    expect(endEvents).toHaveLength(1);
    expect(endEvents[0].exitCode).toBe(-1);
    expect(endEvents[0].reason).toBe('The terminal process crashed');
  });

  it('sets KUBECONFIG to a 0600 file in a 0700 directory and never contains raw kubeconfig in env', async () => {
    vi.useFakeTimers();
    const { statSync, existsSync } = await import('node:fs');
    const { sent, trigger, manager } = makeManager();
    const secretKubeconfig = 'apiVersion: v1\nkind: Config\nusers: [{name: secret-token}]';
    const p = manager.open(1, 'c1', 'Cluster', secretKubeconfig, { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn') as Extract<
      PtyWorkerRequest,
      { type: 'spawn' }
    >;
    expect(spawnReq).toBeDefined();

    const kubeFile = spawnReq.env.KUBECONFIG;
    expect(kubeFile).toBeDefined();
    expect(kubeFile).not.toBe(secretKubeconfig);
    expect(Object.values(spawnReq.env)).not.toContain(secretKubeconfig);

    if (process.platform !== 'win32') {
      const { dirname } = await import('node:path');
      const kubeDir = dirname(kubeFile);
      const fileMode = statSync(kubeFile).mode & 0o777;
      const dirMode = statSync(kubeDir).mode & 0o777;
      expect(fileMode).toBe(0o600);
      expect(dirMode).toBe(0o700);
    }

    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    // After exit, directory is removed
    trigger({ type: 'exit', id: streamId, exitCode: 0 });
    expect(existsSync(kubeFile)).toBe(false);
  });

  it('sends resume only after delivery during 16 ms flush', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    // Data arrives; resume is NOT sent immediately
    trigger({ type: 'data', id: streamId, data: 'chunk-1' });
    const resumeBeforeFlush = sent.filter(m => m.type === 'resume');
    expect(resumeBeforeFlush).toHaveLength(0);

    // After flush interval, data is delivered and resume is sent
    vi.advanceTimersByTime(16);
    const resumeAfterFlush = sent.filter(m => m.type === 'resume');
    expect(resumeAfterFlush).toHaveLength(1);
    expect(resumeAfterFlush[0].id).toBe(streamId);
  });

  it('removes the kubeconfig directory when spawn fails with error', async () => {
    const { existsSync } = await import('node:fs');
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn') as Extract<
      PtyWorkerRequest,
      { type: 'spawn' }
    >;
    const kubeFile = spawnReq.env.KUBECONFIG;
    expect(existsSync(kubeFile)).toBe(true);

    trigger({ type: 'error', id: spawnReq.id, message: 'spawn failed' });
    await expect(p).rejects.toThrow('spawn failed');
    expect(existsSync(kubeFile)).toBe(false);
  });

  it('supports owns(streamId) check without ownerId', async () => {
    vi.useFakeTimers();
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    await Promise.resolve();
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    trigger({ type: 'spawned', id: spawnReq.id });
    const streamId = await p;

    expect(manager.owns(streamId)).toBe(true);
    expect(manager.owns('unknown-id')).toBe(false);
  });

  it('stop() while the shell is still starting kills it behind the spawn and fails open()', async () => {
    const { sent, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    const spawnReq = sent.find(x => x.type === 'spawn')!;
    expect(manager.owns(spawnReq.id)).toBe(true);
    manager.stop(1, spawnReq.id);
    await expect(p).rejects.toThrow('closed before it started');
    const order = sent.map(x => x.type);
    expect(order.indexOf('kill')).toBeGreaterThan(order.indexOf('spawn'));
    expect(manager.owns(spawnReq.id)).toBe(false);
  });

  it('closeForCluster and dropOwner also take down a shell that has not started yet', async () => {
    const { sent, manager } = makeManager();
    const a = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    const b = manager.open(2, 'c2', 'Other', 'kc', { cols: 80, rows: 24 });
    manager.closeForCluster('c1');
    manager.dropOwner(2);
    await expect(a).rejects.toThrow('closed before it started');
    await expect(b).rejects.toThrow('closed before it started');
    expect(sent.filter(x => x.type === 'kill')).toHaveLength(2);
  });

  it("keeps the worker's own message when the spawn fails", async () => {
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    trigger({ type: 'error', id: sent.find(x => x.type === 'spawn')!.id, message: 'no pty here' });
    await expect(p).rejects.toThrow('no pty here');
  });

  it('removes the session and the kubeconfig when the host cannot even be asked', async () => {
    const { host, manager } = makeManager();
    host.spawn = () => {
      throw new Error('worker is gone');
    };
    await expect(manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 })).rejects.toThrow(
      'worker is gone'
    );
    expect(manager.owns(1, 'anything')).toBe(false);
    expect(manager.ownsFor('c1', 'anything')).toBe(false);
  });

  it('ownsFor answers only for the cluster the terminal belongs to', async () => {
    const { sent, trigger, manager } = makeManager();
    const p = manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    const id = sent.find(x => x.type === 'spawn')!.id;
    trigger({ type: 'spawned', id });
    await p;
    expect(manager.ownsFor('c1', id)).toBe(true);
    expect(manager.ownsFor('c2', id)).toBe(false);
  });

  it('treats a size that is not a number as the smallest one', async () => {
    const { sent, manager } = makeManager();
    void manager.open(1, 'c1', 'Cluster', 'kc', {
      cols: Number.NaN,
      rows: Number.NaN
    });
    const spawn = sent.find(x => x.type === 'spawn') as Extract<
      PtyWorkerRequest,
      { type: 'spawn' }
    >;
    expect(spawn.cols).toBe(1);
    expect(spawn.rows).toBe(1);
  });

  it('puts the managed kubectl folder in front of a Windows-style Path and leaves one variable', async () => {
    const before = process.env.Path;
    process.env.Path = '/usr/bin';
    try {
      const { sent, manager } = makeManager();
      void manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24, extraPath: '/managed' });
      const spawn = sent.find(x => x.type === 'spawn') as Extract<
        PtyWorkerRequest,
        { type: 'spawn' }
      >;
      expect(spawn.env.Path).toBeUndefined();
      expect(spawn.env.PATH.startsWith('/managed')).toBe(true);
      expect(spawn.env.PATH).toContain('/usr/bin');
    } finally {
      if (before === undefined) delete process.env.Path;
      else process.env.Path = before;
    }
  });

  it('uses the shell resolver it was given', async () => {
    const { host } = makeFakeHost();
    const shellFn = vi.fn(() => '/opt/custom-shell');
    const manager = new TerminalManager(host, deliver, shellFn, () => true);
    const spawnSpy = vi.spyOn(host, 'spawn');
    void manager.open(1, 'c1', 'Cluster', 'kc', { cols: 80, rows: 24 });
    expect(shellFn).toHaveBeenCalledTimes(1);
    expect(spawnSpy.mock.calls[0][0]).toMatchObject({ file: '/opt/custom-shell' });
  });
});
