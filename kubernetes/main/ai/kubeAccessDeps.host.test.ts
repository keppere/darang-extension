import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => {
  class ClusterOpenError extends Error {
    constructor(
      message: string,
      readonly kind: 'needs-user' | 'unreachable'
    ) {
      super(message);
    }
  }
  return {
    ClusterOpenError,
    secretKey: 'key' as string | null,
    open: new Set<string>(),
    watched: false,
    kubectlRunning: false,
    ensureOpen: vi.fn(),
    closeSession: vi.fn(),
    closeTerminals: vi.fn(),
    requireClusterRow: vi.fn(),
    openFields: vi.fn(),
    flag: vi.fn()
  };
});

vi.mock('@host/main/sealedConnections', () => ({
  requireUserId: async () => 'u1',
  secretKeyService: { getSecretKey: async () => h.secretKey }
}));
vi.mock('../inProcess', () => ({ IN_PROCESS_OWNER: -1, listenInProcess: () => () => {} }));
vi.mock('../clusterAccess', () => ({
  requireClusterRow: h.requireClusterRow,
  openFields: h.openFields,
  prepareCluster: vi.fn(),
  isExecTrusted: vi.fn()
}));
vi.mock('../clusterSession', () => ({
  ensureOpen: h.ensureOpen,
  ClusterOpenError: h.ClusterOpenError
}));
vi.mock('../kubeSessions', () => ({
  kubeSessions: {
    has: (id: string) => h.open.has(id),
    isWatchedOrVisible: () => h.watched,
    close: (id: string) => {
      h.open.delete(id);
      h.closeSession(id);
    }
  },
  kubectlRunner: {
    installed: () => '/usr/bin/kubectl',
    runningFor: () => h.kubectlRunning,
    start: vi.fn(),
    stop: vi.fn()
  },
  terminalManager: { closeForCluster: h.closeTerminals }
}));
vi.mock('../KubeLocalFlagRepository', () => ({ KubeLocalFlagRepository: { isSet: h.flag } }));

import { openSavedCluster } from './kubeAccessDeps';

beforeEach(() => {
  vi.clearAllMocks();
  h.secretKey = 'key';
  h.open.clear();
  h.watched = false;
  h.kubectlRunning = false;
  h.requireClusterRow.mockReturnValue({ id: 'c1', name: 'prod-eu' });
  h.openFields.mockResolvedValue({ environment: 'production', readOnly: true });
  h.ensureOpen.mockImplementation(async (_user: string, id: string) => void h.open.add(id));
});

/** The leases are module state: every test gives back what it took, as a turn does in its `finally`. */
const taken: Array<{ release(): void }> = [];
afterEach(() => {
  for (const cluster of taken.splice(0)) cluster.release();
});

const opened = async () => {
  const result = await openSavedCluster('c1');
  if (!result.ok) throw new Error(result.error);
  taken.push(result.cluster);
  return result.cluster;
};

describe('openSavedCluster', () => {
  it('describes the cluster from its saved row', async () => {
    const cluster = await opened();
    expect(cluster).toMatchObject({ name: 'prod-eu', environment: 'production', readOnly: true });
    h.flag.mockReturnValueOnce(true);
    expect(cluster.kubectlEnabled()).toBe(true);
    expect(h.flag).toHaveBeenCalledWith('u1', 'c1', 'kubectl');
  });

  it('says locked when the master key is not unlocked', async () => {
    h.secretKey = null;
    expect(await openSavedCluster('c1')).toMatchObject({ ok: false, kind: 'locked' });
    expect(h.ensureOpen).not.toHaveBeenCalled();
  });

  it('says not-found for a cluster that is not saved, and locked for one the key cannot open', async () => {
    h.requireClusterRow.mockImplementationOnce(() => {
      throw new Error('This cluster no longer exists.');
    });
    expect(await openSavedCluster('c1')).toMatchObject({ ok: false, kind: 'not-found' });
    h.openFields.mockRejectedValueOnce(
      new Error('This cluster could not be opened with your master key.')
    );
    expect(await openSavedCluster('c1')).toMatchObject({ ok: false, kind: 'locked' });
  });

  it('asks the person to approve an unapproved credential plugin, and starts nothing', async () => {
    h.ensureOpen.mockRejectedValueOnce(
      new h.ClusterOpenError('You have not approved it.', 'needs-user')
    );
    const result = await openSavedCluster('c1');
    expect(result).toMatchObject({ ok: false, kind: 'needs-user' });
    expect((result as { error: string }).error).toContain('Approve this cluster');
    expect(h.open.size).toBe(0);
  });

  it('says unreachable when the cluster does not answer', async () => {
    h.ensureOpen.mockRejectedValueOnce(
      new h.ClusterOpenError('The cluster refused the connection.', 'unreachable')
    );
    expect(await openSavedCluster('c1')).toMatchObject({ ok: false, kind: 'unreachable' });
    h.ensureOpen.mockRejectedValueOnce(new Error('boom'));
    expect(await openSavedCluster('c1')).toMatchObject({ ok: false, kind: 'unreachable' });
  });
});

describe('releasing', () => {
  it('closes a worker it started when the last access is released, the way the page disconnects', async () => {
    const a = await opened();
    const b = await opened();
    a.release();
    a.release();
    expect(h.closeSession).not.toHaveBeenCalled();
    b.release();
    expect(h.closeTerminals).toHaveBeenCalledWith('c1');
    expect(h.closeSession).toHaveBeenCalledWith('c1');
  });

  it('two turns opening the same cluster at once share one lease (agy review B)', async () => {
    // The first open is still in flight (ensureOpen waits) when the second turn asks for the same cluster.
    let finishFirst!: () => void;
    h.ensureOpen.mockImplementationOnce(
      (_user: string, id: string) =>
        new Promise<void>(resolve => {
          finishFirst = () => {
            h.open.add(id);
            resolve();
          };
        })
    );
    const first = opened();
    while (h.ensureOpen.mock.calls.length === 0) await new Promise(r => setTimeout(r, 1));
    const second = opened();
    await new Promise(r => setTimeout(r, 20));
    finishFirst();
    const [a, b] = [await first, await second];
    a.release();
    // The second turn still holds the cluster: the first release must not close it.
    expect(h.closeSession).not.toHaveBeenCalled();
    b.release();
    expect(h.closeSession).toHaveBeenCalledWith('c1');
  });

  it('a failed open gives its lease back', async () => {
    h.ensureOpen.mockRejectedValueOnce(new Error('refused'));
    const failed = await openSavedCluster('c1');
    expect(failed.ok).toBe(false);
    const cluster = await opened();
    cluster.release();
    expect(h.closeSession).toHaveBeenCalledWith('c1');
  });

  it('leaves a worker the app already had open', async () => {
    h.open.add('c1');
    const cluster = await opened();
    cluster.release();
    expect(h.closeSession).not.toHaveBeenCalled();
  });

  it('leaves a worker a window has taken up, or that runs a kubectl', async () => {
    const watched = await opened();
    h.watched = true;
    watched.release();
    expect(h.closeSession).not.toHaveBeenCalled();

    h.watched = false;
    h.open.clear();
    const running = await opened();
    h.kubectlRunning = true;
    running.release();
    expect(h.closeSession).not.toHaveBeenCalled();
  });
});
