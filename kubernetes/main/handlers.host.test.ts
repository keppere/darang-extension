import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import net from 'node:net';

import type { IpcChannel, IpcResponse } from '@shared/types/ipc.types';
import type { ConnectionConfig } from '@shared/types/connection.types';
import type { KubeStreamEvent, KubeWatchBatch } from '@ext/kubernetes/shared/types';
import type { KubeWorkerMessage } from './workerProtocol';
import type * as DbTunnels from '@host/main/dbTunnels';
import type { SocketTunnelHandle } from '@host/main/dbTunnels';

/** What `handle()` wraps around a handler's result; `data` is only there when `success` is true. */
interface IpcEnvelope<T = unknown> {
  success: boolean;
  data: T;
  error?: string;
}
type IpcMainHandler = (event: unknown, req?: unknown) => Promise<IpcEnvelope>;

const { mockWindows } = vi.hoisted(() => ({ mockWindows: [] as unknown[] }));
const ipcHandlers = new Map<string, IpcMainHandler>();
vi.mock('electron', () => ({
  app: { on: vi.fn(), getPath: () => '/tmp', isPackaged: false },
  BrowserWindow: { getAllWindows: () => mockWindows },
  ipcMain: {
    handle: vi.fn((channel: string, fn: IpcMainHandler) => {
      ipcHandlers.set(channel, fn);
    })
  },
  shell: { openExternal: vi.fn() }
}));

const { secretsStore, secureStoreMock } = vi.hoisted(() => {
  const secretsStore = new Map<string, string>();
  const secureStoreMock = {
    get: vi.fn((k: string) => secretsStore.get(k) ?? null),
    set: vi.fn((k: string, v: string) => {
      secretsStore.set(k, v);
    }),
    delete: vi.fn((k: string) => secretsStore.delete(k))
  };
  return { secretsStore, secureStoreMock };
});
vi.mock('@electron/services/secureStore', () => ({ secureStore: secureStoreMock }));

const { dbRef } = vi.hoisted(() => ({ dbRef: { db: null as Database.Database | null } }));
vi.mock('@electron/utils/LocalDatabase', () => ({ getLocalDb: () => dbRef.db }));

/** The database of the running test; set in `beforeEach`. */
function localDb(): Database.Database {
  if (!dbRef.db) throw new Error('the test database is not open');
  return dbRef.db;
}

const { ownerMock } = vi.hoisted(() => ({
  ownerMock: { getOwnerId: vi.fn((): string => 'user-1') }
}));
vi.mock('@electron/services/LocalOwnerService', () => ({ localOwner: ownerMock }));

const { syncMock } = vi.hoisted(() => ({
  syncMock: { triggerSync: vi.fn(), waitForSyncIdle: vi.fn(async () => {}) }
}));
vi.mock('@electron/services/SyncService', () => ({
  syncService: syncMock,
  currentSyncProblem: () => undefined,
  onSyncCycleEnd: vi.fn()
}));

const { delivered, workers } = vi.hoisted(() => ({
  delivered: [] as Array<{ ownerId: number; batch: KubeWatchBatch | KubeStreamEvent }>,
  /** Every worker the manager started, so a test can kill one the way the OS would. */
  workers: [] as Array<{ crash(): void }>
}));
const { capabilitiesMock } = vi.hoisted(() => ({
  capabilitiesMock: vi.fn<typeof DbTunnels.getConnectionCapabilities>()
}));
vi.mock('@host/main/dbTunnels', async importOriginal => {
  const original = await importOriginal<typeof DbTunnels>();
  capabilitiesMock.mockImplementation(original.getConnectionCapabilities);
  return { ...original, getConnectionCapabilities: capabilitiesMock };
});
vi.mock('./kubeSessions', async () => {
  // The real manager and the real worker logic, joined in this process: only Electron is left out.
  const { KubeSessionManager } = await import('./KubeSessionManager');
  const { createKubeWorkerHost } = await import('./workerHost');
  const { KubectlRunner } = await import('./kubectl');
  const { KubectlInstaller } = await import('./kubectlInstall');
  // The terminal manager needs a pty worker: its calls are recorded, and a test says what `owns` answers.
  const terminalManager = {
    ownsFor: vi.fn((_clusterId: string, _streamId: string) => false),
    open: vi.fn(async () => 'term-1'),
    write: vi.fn(),
    resize: vi.fn(),
    stop: vi.fn(),
    dropOwner: vi.fn(),
    closeForCluster: vi.fn(),
    closeAll: vi.fn()
  };
  return {
    terminalManager,
    kubectlInstaller: new KubectlInstaller(() => undefined),
    kubectlRunner: new KubectlRunner(() => undefined),
    kubeSessions: new KubeSessionManager(
      () => {
        let onMessage: ((m: KubeWorkerMessage) => void) | undefined;
        let onExit: ((code: number | null) => void) | undefined;
        const host = createKubeWorkerHost(m => queueMicrotask(() => onMessage?.(m)));
        workers.push({
          crash: () => {
            host.close();
            onExit?.(1);
          }
        });
        return {
          post: request => void host.handle(request),
          onMessage: listener => (onMessage = listener),
          onExit: listener => (onExit = listener),
          kill: () => host.close()
        };
      },
      (ownerId, batch) => delivered.push({ ownerId, batch })
    )
  };
});

import {
  checkFieldSelector,
  checkLabelSelector,
  kubeTunnelProvider,
  registerKubeHandlers
} from './handlers';
import { createExtensionIpc } from '@host/main/ipc';
import { manifest } from '../manifest';
import { kubeSessions, kubectlRunner, terminalManager } from './kubeSessions';
import { FakeApiServer } from './testing/fakeApiServer';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { secretKeyService } from '@host/main/sealedConnections';
import { KubeExecTrustRepository } from './KubeExecTrustRepository';
import { decryptPayload } from '@host/main/testing/crypto';
import { openFields, requireClusterRow } from './clusterAccess';
import {
  EXTENSION_CONNECTION_KINDS_SQL,
  EXTENSION_TABLES_SQL,
  recordExtensionConnectionKinds,
  recordExtensionTables
} from '@host/main/testing/extensionTables';

// Every seal runs the real scrypt KDF.
vi.setConfig({ testTimeout: 30_000 });

const USER = 'user-1';
const KEY = 'master-key';
const SECRET_TOKEN = 'super-secret-bearer-token';

const KUBECONFIG = `
apiVersion: v1
kind: Config
current-context: prod
clusters:
  - { name: prod-c, cluster: { server: 'https://api.prod.example.com', certificate-authority-data: Q0E= } }
  - { name: local-c, cluster: { server: 'https://127.0.0.1:6443', certificate-authority-data: Q0E= } }
users:
  - { name: admin, user: { token: ${SECRET_TOKEN} } }
  - { name: eks, user: { exec: { command: aws, args: [eks, get-token] } } }
contexts:
  - { name: prod, context: { cluster: prod-c, user: admin, namespace: payments } }
  - { name: local, context: { cluster: local-c, user: eks } }
`;

function recordOwnDeclarations(db: Database.Database): void {
  db.exec(EXTENSION_TABLES_SQL);
  db.exec(EXTENSION_CONNECTION_KINDS_SQL);
  recordExtensionTables(
    db,
    (manifest.localTables ?? []).map(table => ({ extensionId: manifest.id, table }))
  );
  recordExtensionConnectionKinds(
    db,
    (manifest.connectionKinds ?? []).map(kind => ({ extensionId: manifest.id, kind }))
  );
}

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE connections (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT NOT NULL, dialect TEXT NOT NULL,
      encryptedPayload TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      isDirty INTEGER DEFAULT 0, isDeleted INTEGER DEFAULT 0, isLocalOnly INTEGER DEFAULT 0);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, isDeleted INTEGER DEFAULT 0);
    CREATE TABLE project_connections (projectId TEXT NOT NULL, connectionId TEXT NOT NULL);
    CREATE TABLE tab_sessions (connectionId TEXT NOT NULL, userId TEXT NOT NULL);
    CREATE TABLE query_history (connectionId TEXT);
    CREATE TABLE erd_cache (connectionId TEXT);
    CREATE TABLE erd_node_positions (connectionId TEXT);
    CREATE TABLE schema_index (connectionId TEXT);
    CREATE TABLE schema_index_runs (connectionId TEXT);
    CREATE TABLE kube_index (userId TEXT NOT NULL, connectionId TEXT NOT NULL, grp TEXT NOT NULL, version TEXT NOT NULL, resource TEXT NOT NULL, kind TEXT NOT NULL, namespace TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, indexedAt INTEGER NOT NULL, PRIMARY KEY (userId, connectionId, grp, resource, namespace, name));
    CREATE TABLE kube_index_runs (userId TEXT NOT NULL, connectionId TEXT NOT NULL, indexedAt INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (userId, connectionId));
    CREATE TABLE kube_forwards (userId TEXT NOT NULL, connectionId TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, pairs TEXT NOT NULL, updatedAt TEXT NOT NULL, PRIMARY KEY (userId, connectionId, id));
    CREATE TABLE kube_local_flags (userId TEXT NOT NULL, connectionId TEXT NOT NULL, flag TEXT NOT NULL, setAt TEXT NOT NULL, PRIMARY KEY (userId, connectionId, flag));
    CREATE TABLE connection_secrets (connectionId TEXT NOT NULL, name TEXT NOT NULL, sealedPayload TEXT NOT NULL, updatedAt TEXT NOT NULL, PRIMARY KEY (connectionId, name));
    CREATE TABLE ai_audit (id TEXT PRIMARY KEY, userId TEXT NOT NULL, turnId TEXT, connectionId TEXT NOT NULL, kind TEXT NOT NULL, operation TEXT NOT NULL, tier TEXT NOT NULL, decision TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT, durationMs INTEGER, createdAt TEXT NOT NULL);
    CREATE TABLE ai_action_approvals (connectionId TEXT NOT NULL, actionKey TEXT NOT NULL, userId TEXT NOT NULL, grantedAt TEXT NOT NULL, PRIMARY KEY (connectionId, actionKey, userId));
    CREATE TABLE kube_exec_trust (userId TEXT NOT NULL, connectionId TEXT NOT NULL,
      hash TEXT NOT NULL, command TEXT NOT NULL, trustedAt TEXT NOT NULL,
      PRIMARY KEY (userId, connectionId, hash));
  `);
  // What LocalDatabase records when it opens: the purges read the record.
  recordOwnDeclarations(db);
  return db;
}

// `ipcMain.handle` listeners receive the event first.
const call = <C extends IpcChannel>(
  channel: C,
  req?: unknown,
  event: unknown = { sender: { id: 1, once: vi.fn(), on: vi.fn(), isDestroyed: () => false } }
) => ipcHandlers.get(channel)!(event, req) as Promise<IpcEnvelope<IpcResponse<C>>>;
const rowOf = (id: string) =>
  localDb().prepare('SELECT * FROM connections WHERE id = ?').get(id) as {
    encryptedPayload: string;
  } & Record<string, unknown>;

async function preview(content: string = KUBECONFIG) {
  const res = await call('kube:import-preview', { source: { type: 'content', content } });
  expect(res.success).toBe(true);
  return res.data as { handle: string; contexts: Array<{ contextName: string }> };
}

async function addCluster(contextName = 'prod', extra: Record<string, unknown> = {}) {
  const { handle } = await preview();
  const res = await call('kube:add', {
    name: contextName,
    import: { handle, contextName },
    ...extra
  });
  expect(res.success, JSON.stringify(res)).toBe(true);
  return res.data;
}

/** The cluster's tunnel provider, opened the way the adapter proxy does; it always answers with a socket. */
async function openTunnel(config: ConnectionConfig): Promise<SocketTunnelHandle> {
  const opened = await kubeTunnelProvider.open(config);
  if (opened.via !== 'socket') throw new Error('expected a socket tunnel');
  return opened.handle;
}

beforeEach(async () => {
  ipcHandlers.clear();
  secretsStore.clear();
  ownerMock.getOwnerId.mockReset().mockReturnValue(USER);
  syncMock.triggerSync.mockReset();
  dbRef.db = makeDb();
  registerKubeHandlers(createExtensionIpc(manifest));
  // Core's connection handlers, for the cluster rows' delete and list (loaded the way core loads them).
  (await import('@electron/ipc/connection.handler')).registerConnectionHandlers();
  await secretKeyService.setSecretKey(KEY);
});

describe('kube:import-preview', () => {
  it('describes every context and exposes no credential', async () => {
    const res = await call('kube:import-preview', {
      source: { type: 'content', content: KUBECONFIG }
    });
    expect(res.data.contexts.map(c => c.contextName)).toEqual(['prod', 'local']);
    expect(JSON.stringify(res.data)).not.toContain(SECRET_TOKEN);
    expect(JSON.stringify(res.data)).not.toContain('Q0E=');
  });

  it('rejects text that is not a kubeconfig', async () => {
    const res = await call('kube:import-preview', {
      source: { type: 'content', content: 'postgres://app@db/shop' }
    });
    expect(res).toMatchObject({ success: false });
    expect(res.error).toMatch(/not a kubeconfig|not valid YAML/);
  });

  it('refuses a pasted kubeconfig that names a file, before reading anything', async () => {
    const evil = `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: 'https://x'}}]\nusers: [{name: u, user: {tokenFile: /etc/passwd}}]\ncontexts: [{name: k, context: {cluster: c, user: u}}]`;
    const { handle } = await preview(evil);
    const res = await call('kube:add', { name: 'x', import: { handle, contextName: 'k' } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/embed its credentials/);
    expect(localDb().prepare('SELECT COUNT(*) AS n FROM connections').get()).toEqual({ n: 0 });
  });
});

describe('kube:add and kube:list', () => {
  it('seals the kubeconfig and returns metadata only', async () => {
    const added = await addCluster('prod', { environment: 'production' });
    expect(added).toMatchObject({
      kind: 'kubernetes',
      contextName: 'prod',
      serverUrl: 'https://api.prod.example.com',
      authKind: 'token',
      defaultNamespace: 'payments',
      readOnly: true
    });
    expect(JSON.stringify(added)).not.toContain(SECRET_TOKEN);

    const row = rowOf(added.id);
    expect(row).toMatchObject({ dialect: 'kubernetes', isDirty: 1, isLocalOnly: 0 });
    expect(row.encryptedPayload).not.toContain(SECRET_TOKEN);
    const sealed = JSON.parse(decryptPayload(JSON.parse(row.encryptedPayload), KEY));
    expect(sealed.kubeconfig).toContain(SECRET_TOKEN);
    expect(sealed).not.toHaveProperty('kind');
    expect(syncMock.triggerSync).toHaveBeenCalled();

    const listed = await call('kube:list');
    expect(listed.data).toHaveLength(1);
    expect(listed.data[0]).toMatchObject({ id: added.id, name: 'prod' });
    expect(listed.data[0].decryptionRequired).toBeUndefined();
    expect(JSON.stringify(listed.data)).not.toContain(SECRET_TOKEN);
  });

  it('keeps a loopback cluster on this device: never dirty, never pushed', async () => {
    const added = await addCluster('local');
    expect(rowOf(added.id)).toMatchObject({ isLocalOnly: 1, isDirty: 0 });
  });

  it('stays local-only after it is opened to connect: a sync must not mistake it for a synced row', async () => {
    // Opening a saved cluster (every connect, test, shell…) decrypts its row; that read re-checks the
    // local-only flag. Reading it as "not local" cleared the flag on a clean row, so the next pull
    // found it missing from the server's list and deleted it.
    const added = await addCluster('local');
    await openFields(USER, KEY, requireClusterRow(USER, added.id));
    expect(rowOf(added.id)).toMatchObject({ isLocalOnly: 1, isDirty: 0 });
  });

  it('is not handed to anything that expects a database connection', async () => {
    await addCluster('prod');
    const dbs = await call('connection:list');
    expect(dbs.data).toEqual([]);
  });

  it('lists a locked cluster, without a server or credentials, when the master key is missing', async () => {
    await addCluster('prod');
    secretsStore.clear();
    vi.spyOn(secretKeyService, 'getSecretKey').mockResolvedValueOnce(null);
    const listed = await call('kube:list');
    expect(listed.data[0]).toMatchObject({ decryptionRequired: true, serverUrl: '' });
  });

  it('survives a master-key change like any other sealed row', async () => {
    const added = await addCluster('prod');
    const { changeSecretKey } = await import('@electron/services/MasterKeyService');
    await changeSecretKey('a-new-master-key', USER);
    const listed = await call('kube:list');
    expect(listed.data[0]).toMatchObject({
      id: added.id,
      serverUrl: 'https://api.prod.example.com'
    });
    expect(listed.data[0].decryptionRequired).toBeUndefined();
  });
});

describe('kube:update', () => {
  it('renames and rescopes without touching the saved credentials', async () => {
    const added = await addCluster('prod');
    const before = rowOf(added.id).encryptedPayload;
    const res = await call('kube:update', {
      id: added.id,
      name: 'renamed',
      defaultNamespace: 'checkout'
    });
    expect(res.data).toMatchObject({
      name: 'renamed',
      defaultNamespace: 'checkout',
      authKind: 'token'
    });
    expect(rowOf(added.id).encryptedPayload).not.toBe(before);
    const sealed = JSON.parse(decryptPayload(JSON.parse(rowOf(added.id).encryptedPayload), KEY));
    expect(sealed.kubeconfig).toContain(SECRET_TOKEN);
  });

  it('forgets plugin approvals when the credentials are replaced, and only then', async () => {
    const added = await addCluster('local');
    KubeExecTrustRepository.trust(USER, added.id, 'hash-1', 'aws');

    await call('kube:update', { id: added.id, name: 'still local' });
    expect(KubeExecTrustRepository.isTrusted(USER, added.id, 'hash-1')).toBe(true);

    const { handle } = await preview();
    await call('kube:update', {
      id: added.id,
      name: 'again',
      import: { handle, contextName: 'local' }
    });
    expect(KubeExecTrustRepository.isTrusted(USER, added.id, 'hash-1')).toBe(false);
  });

  it('refuses a cluster that does not exist', async () => {
    const res = await call('kube:update', { id: 'missing', name: 'x' });
    expect(res).toMatchObject({ success: false, error: 'This cluster no longer exists.' });
  });
});

describe('kube:remove', () => {
  it("tombstones a synced cluster for the next push, and drops this device's approvals", async () => {
    const added = await addCluster('prod');
    KubeExecTrustRepository.trust(USER, added.id, 'h', 'aws');
    await call('kube:remove', { id: added.id });
    expect(rowOf(added.id)).toMatchObject({ isDeleted: 1, isDirty: 1 });
    expect(KubeExecTrustRepository.isTrusted(USER, added.id, 'h')).toBe(false);
    expect((await call('kube:list')).data).toEqual([]);
  });

  it('deletes a local-only cluster outright', async () => {
    const added = await addCluster('local');
    await call('kube:remove', { id: added.id });
    expect(rowOf(added.id)).toBeUndefined();
  });
});

describe('import handles', () => {
  it('is spent once the cluster is saved', async () => {
    const { handle } = await preview();
    const first = await call('kube:add', { name: 'a', import: { handle, contextName: 'prod' } });
    expect(first.success).toBe(true);
    const second = await call('kube:add', { name: 'b', import: { handle, contextName: 'local' } });
    expect(second.success).toBe(false);
    expect(second.error).toMatch(/no longer loaded/);
  });
});

describe('talking to a cluster', () => {
  let server: FakeApiServer;

  async function addFake(user?: string, name = 'fake', extra: Record<string, unknown> = {}) {
    const { handle } = await preview(server.kubeconfig(user));
    const res = await call('kube:add', {
      name,
      import: { handle, contextName: 'fake' },
      ...extra
    });
    expect(res.success, JSON.stringify(res)).toBe(true);
    return res.data as { id: string };
  }

  beforeEach(async () => {
    delivered.length = 0;
    server = new FakeApiServer({ token: 'good' });
    await server.start();
  });

  afterEach(async () => {
    kubeSessions.closeAll();
    await server.stop();
  });

  it('connects, discovers, lists and reads, starting the worker on demand', async () => {
    const { id } = await addFake('token: good');
    server.add('pods', {
      metadata: { name: 'p1', namespace: 'payments' },
      status: { phase: 'Running' }
    });
    server.add('secrets', {
      metadata: { name: 'pg', namespace: 'payments' },
      data: { password: Buffer.from('hunter2').toString('base64') }
    });

    // Nothing was connected: the first read connects.
    expect(kubeSessions.has(id)).toBe(false);
    const discovered = await call('kube:discover', { id });
    expect(discovered.success, JSON.stringify(discovered)).toBe(true);
    expect(kubeSessions.has(id)).toBe(true);
    expect(discovered.data.some(r => r.resource === 'pods')).toBe(true);

    const table = await call('kube:list-resources', {
      id,
      key: { group: '', version: 'v1', resource: 'pods' },
      namespace: 'payments'
    });
    expect(table.data.rows[0][0]).toBe('p1');

    const ref = {
      group: '',
      version: 'v1',
      resource: 'secrets',
      namespace: 'payments',
      name: 'pg'
    };
    const yaml = await call('kube:object', { id, ref, format: 'yaml' });
    expect(yaml.data).not.toContain('hunter2');
    expect(yaml.data).toContain('<redacted>');
    expect((await call('kube:reveal-secret', { id, ref, key: 'password' })).data).toBe('hunter2');
  });

  it('opens one worker, not several, when many reads arrive before the cluster is open', async () => {
    const { id } = await addFake('token: good');
    const open = vi.spyOn(kubeSessions, 'open');
    const key = { group: '', version: 'v1', resource: 'pods' };
    const results = await Promise.all([
      call('kube:discover', { id }),
      call('kube:namespaces', { id }),
      call('kube:list-resources', { id, key }),
      call('kube:connect', { id })
    ]);
    expect(results.map(r => r.success)).toEqual([true, true, true, true]);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('opens the cluster again after its worker dies and puts the forwards back (UAT K-21)', async () => {
    const { id } = await addFake('token: good');
    server.add('pods', { metadata: { name: 'web-0', namespace: 'shop' } });
    await call('kube:connect', { id });
    const opened = await call('kube:forward-open', {
      id,
      target: { namespace: 'shop', kind: 'pod', name: 'web-0' },
      pairs: [{ local: 0, remote: 80 }]
    });
    expect(opened.success, JSON.stringify(opened)).toBe(true);
    const local = opened.data.pairs[0].local;

    workers.at(-1)!.crash();

    await vi.waitFor(async () => {
      const listed = (await call('kube:forward-list', { id })).data as Array<{
        pairs: Array<{ local: number }>;
        problem?: string;
      }>;
      expect(listed).toHaveLength(1);
      expect(listed[0].pairs[0].local).toBe(local);
      expect(listed[0].problem).toBeUndefined();
    });
    expect(kubeSessions.has(id)).toBe(true);
  });

  it('does not leave a worker registered when it never answered the connect', async () => {
    const { id } = await addFake('token: good');
    const request = vi.spyOn(kubeSessions, 'request').mockRejectedValueOnce(new Error('timeout'));
    const res = await call('kube:connect', { id });
    expect(res.success).toBe(false);
    expect(kubeSessions.has(id)).toBe(false);
    request.mockRestore();
    expect((await call('kube:connect', { id })).data.ok).toBe(true);
  });

  it("will not answer for a cluster that is open but is not this user's", async () => {
    const { id } = await addFake('token: good');
    await call('kube:connect', { id });
    ownerMock.getOwnerId.mockReturnValue('someone-else');
    for (const [channel, req] of [
      ['kube:discover', { id }],
      ['kube:namespaces', { id }],
      ['kube:disconnect', { id }],
      ['kube:watch-stop', { id, watchId: 'w' }]
    ] as const) {
      const res = await call(channel, req);
      expect(res.success, channel).toBe(false);
      expect(res.error).toBe('This cluster no longer exists.');
    }
    expect(kubeSessions.has(id)).toBe(true);
  });

  it('refuses a watch for a window that has already closed', async () => {
    const { id } = await addFake('token: good');
    const res = await call(
      'kube:watch-start',
      { id, key: { group: '', version: 'v1', resource: 'pods' } },
      { sender: { id: 9, once: vi.fn(), on: vi.fn(), isDestroyed: () => true } }
    );
    expect(res.success).toBe(false);
    expect(server.watcherCount).toBe(0);
  });

  it('reports what is wrong when the cluster rejects the credentials', async () => {
    const { id } = await addFake('token: wrong');
    const res = await call('kube:connect', { id });
    expect(res.data.ok).toBe(false);
    const read = await call('kube:discover', { id });
    expect(read.success).toBe(false);
    expect(read.error).toMatch(/did not accept these credentials/);
    expect(kubeSessions.has(id)).toBe(false);
  });

  it('delivers a watch to the window that started it', async () => {
    const { id } = await addFake('token: good');
    const sender = { id: 42, once: vi.fn(), on: vi.fn(), isDestroyed: () => false };
    const started = await call(
      'kube:watch-start',
      { id, key: { group: '', version: 'v1', resource: 'pods' } },
      { sender }
    );
    expect(started.success).toBe(true);
    for (let i = 0; i < 100 && server.watcherCount === 0; i++)
      await new Promise(r => setTimeout(r, 20));
    server.publishAdded('pods', { metadata: { name: 'new', namespace: 'payments' } });
    for (let i = 0; i < 100 && delivered.length === 0; i++)
      await new Promise(r => setTimeout(r, 20));
    expect(delivered[0].ownerId).toBe(42);
    expect(delivered[0].batch).toMatchObject({ id, watchId: started.data.watchId, kind: 'events' });
    // The window's closing, or its page being reloaded, stops its watches.
    expect(sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function));
    expect(sender.on).toHaveBeenCalledWith('did-navigate', expect.any(Function));
    expect(sender.on).toHaveBeenCalledWith('render-process-gone', expect.any(Function));
    await call('kube:watch-stop', { id, watchId: started.data.watchId });
    for (let i = 0; i < 100 && server.watcherCount > 0; i++)
      await new Promise(r => setTimeout(r, 20));
    expect(server.watcherCount).toBe(0);
  });

  it('validates name and withObject on watch-start', async () => {
    const { id } = await addFake('token: good');
    const sender = { id: 43, once: vi.fn(), on: vi.fn(), isDestroyed: () => false };
    const base = { id, key: { group: '', version: 'v1', resource: 'pods' } };

    const emptyName = await call('kube:watch-start', { ...base, name: '' }, { sender });
    expect(emptyName.success).toBe(false);
    expect(emptyName.error).toMatch(/not an object name/);

    const longName = await call('kube:watch-start', { ...base, name: 'a'.repeat(254) }, { sender });
    expect(longName.success).toBe(false);
    expect(longName.error).toMatch(/not an object name/);

    const ctrlName = await call('kube:watch-start', { ...base, name: 'pod\x00bad' }, { sender });
    expect(ctrlName.success).toBe(false);
    expect(ctrlName.error).toMatch(/not an object name/);

    const badFlag = await call('kube:watch-start', { ...base, withObject: 'yes' }, { sender });
    expect(badFlag.success).toBe(false);
    expect(badFlag.error).toMatch(/withObject/);

    const valid = await call(
      'kube:watch-start',
      { ...base, name: 'my-pod-1', withObject: true },
      { sender }
    );
    expect(valid.success).toBe(true);
  });

  it('validates labelSelector and fieldSelector on list-resources and watch-start', async () => {
    const { id } = await addFake('token: good');
    const sender = { id: 44, once: vi.fn(), on: vi.fn(), isDestroyed: () => false };
    const base = { id, key: { group: '', version: 'v1', resource: 'pods' } };

    // Accepts valid label selectors
    for (const labelSelector of ['app.kubernetes.io/instance=web', 'a=b,c in (d,e)']) {
      const listRes = await call('kube:list-resources', { ...base, labelSelector });
      expect(listRes.success, `list with ${labelSelector}`).toBe(true);

      const watchRes = await call('kube:watch-start', { ...base, labelSelector }, { sender });
      expect(watchRes.success, `watch with ${labelSelector}`).toBe(true);
      if (watchRes.data?.watchId) {
        await call('kube:watch-stop', { id, watchId: watchRes.data.watchId });
      }
    }

    // Accepts valid field selectors
    for (const fieldSelector of ['spec.nodeName=n1', 'status.phase!=Succeeded,spec.nodeName=n']) {
      const listRes = await call('kube:list-resources', { ...base, fieldSelector });
      expect(listRes.success, `list with ${fieldSelector}`).toBe(true);

      const watchRes = await call('kube:watch-start', { ...base, fieldSelector }, { sender });
      expect(watchRes.success, `watch with ${fieldSelector}`).toBe(true);
      if (watchRes.data?.watchId) {
        await call('kube:watch-stop', { id, watchId: watchRes.data.watchId });
      }
    }

    // Refuses strings with control characters
    const ctrlLabel = await call('kube:list-resources', {
      ...base,
      labelSelector: 'app=web\x00bad'
    });
    expect(ctrlLabel.success).toBe(false);
    expect(ctrlLabel.error).toMatch(/not a selector/);

    const ctrlField = await call('kube:list-resources', {
      ...base,
      fieldSelector: 'spec.nodeName=n\x001'
    });
    expect(ctrlField.success).toBe(false);
    expect(ctrlField.error).toMatch(/not a field selector/);

    // Refuses label selector longer than 2048 characters
    const longLabel = await call('kube:list-resources', {
      ...base,
      labelSelector: 'a'.repeat(2049)
    });
    expect(longLabel.success).toBe(false);
    expect(longLabel.error).toMatch(/not a selector/);

    // Refuses field selector with a space
    const spaceField = await call('kube:list-resources', {
      ...base,
      fieldSelector: 'spec.nodeName=n 1'
    });
    expect(spaceField.success).toBe(false);
    expect(spaceField.error).toMatch(/not a field selector/);

    // Refuses field selector over 512 characters
    const longField = await call('kube:list-resources', {
      ...base,
      fieldSelector: 'a'.repeat(513)
    });
    expect(longField.success).toBe(false);
    expect(longField.error).toMatch(/not a field selector/);

    // Refuses name + either selector together on a watch
    const nameWithLabel = await call(
      'kube:watch-start',
      { ...base, name: 'p1', labelSelector: 'app=web' },
      { sender }
    );
    expect(nameWithLabel.success).toBe(false);
    expect(nameWithLabel.error).toMatch(/cannot take a label or field selector/);

    const nameWithField = await call(
      'kube:watch-start',
      { ...base, name: 'p1', fieldSelector: 'spec.nodeName=n1' },
      { sender }
    );
    expect(nameWithField.success).toBe(false);
    expect(nameWithField.error).toMatch(/cannot take a label or field selector/);
  });

  it('validates selectors with exported helpers', () => {
    expect(() => checkLabelSelector('app.kubernetes.io/instance=web')).not.toThrow();
    expect(() => checkLabelSelector('a=b,c in (d,e)')).not.toThrow();
    expect(() => checkLabelSelector('bad\x00')).toThrow(/not a selector/);
    expect(() => checkLabelSelector('a'.repeat(2049))).toThrow(/not a selector/);
    expect(() => checkLabelSelector(undefined)).not.toThrow();
    expect(() => checkLabelSelector(undefined, { required: true })).toThrow(/not a selector/);

    expect(() => checkFieldSelector('spec.nodeName=n1')).not.toThrow();
    expect(() => checkFieldSelector('spec.nodeName=n 1')).toThrow(/not a field selector/);
    expect(() => checkFieldSelector('spec.nodeName=\x00')).toThrow(/not a field selector/);
    expect(() => checkFieldSelector('a'.repeat(513))).toThrow(/not a field selector/);
    expect(() => checkFieldSelector(undefined)).not.toThrow();
  });

  it('closes the worker when the cluster is removed or its credentials are replaced', async () => {
    const { id } = await addFake('token: good');
    await call('kube:connect', { id });
    expect(kubeSessions.has(id)).toBe(true);
    const { handle } = await preview(server.kubeconfig('token: good'));
    await call('kube:update', { id, name: 'again', import: { handle, contextName: 'fake' } });
    expect(kubeSessions.has(id)).toBe(false);
    await call('kube:connect', { id });
    await call('kube:remove', { id });
    expect(kubeSessions.has(id)).toBe(false);
  });

  describe('database tunnels', () => {
    let echo: net.Server;
    beforeEach(async () => {
      echo = net.createServer(socket => socket.on('data', d => socket.write(`db:${d}`)));
      await new Promise<void>(r => echo.listen(0, '127.0.0.1', r));
      server.add('pods', {
        metadata: { name: 'db-0', namespace: 'data' },
        spec: { containers: [{ name: 'pg', ports: [{ name: 'postgres', containerPort: 5432 }] }] }
      });
      server.forwardTo('data', 'db-0', 5432, (echo.address() as net.AddressInfo).port);
    });
    afterEach(() => echo.close());

    const kubeTunnel = (id: string): NonNullable<ConnectionConfig['kubeTunnel']> => ({
      clusterId: id,
      namespace: 'data',
      kind: 'pod',
      name: 'db-0',
      port: 5432
    });
    const config = (id: string, extra: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
      id: 'db-connection',
      name: 'db',
      dialect: 'postgresql',
      host: 'db.data.svc',
      port: 5432,
      user: '',
      kubeTunnel: kubeTunnel(id),
      ...extra
    });
    const ask = (path: string, text: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect(path);
        socket.once('data', d => {
          socket.end();
          resolve(String(d));
        });
        socket.on('error', reject);
        socket.write(text);
      });

    it('gives a database connection a socket into the cluster, starting the cluster on demand', async () => {
      const { id } = await addFake('token: good');
      expect(kubeSessions.has(id)).toBe(false);
      const tunnel = await openTunnel(config(id));
      expect(kubeSessions.has(id)).toBe(true);
      expect(await ask(tunnel.socketPath, 'select 1')).toBe('db:select 1');
      tunnel.close();
      await expect(ask(tunnel.socketPath, 'late')).rejects.toBeTruthy();
    });

    it.each(['mysql', 'mssql', 'mongodb', 'redis'])(
      'gives a %s connection a socket into the cluster',
      async dialect => {
        const { id } = await addFake('token: good');
        const tunnel = await openTunnel(config(id, { dialect }));
        expect(await ask(tunnel.socketPath, 'ping')).toBe('db:ping');
        tunnel.close();
      }
    );

    it('opens a tunnel the host leases, whose dialect need not be installed', async () => {
      const { id } = await addFake('token: good');
      const { getConnectionCapabilities } =
        await vi.importActual<typeof DbTunnels>('@host/main/dbTunnels');
      const notInstalled = getConnectionCapabilities('not-installed');
      expect(notInstalled.supportsSshTunnel).toBe(false);
      capabilitiesMock.mockReturnValue(notInstalled);
      try {
        // What `leaseConfig` (electron/tunnels/tunnelLeases.ts) builds for a request of the API Client.
        const tunnel = await openTunnel(
          config(id, { id: 'tunnel-lease', name: 'Tunnel', dialect: 'postgresql' })
        );
        expect(await ask(tunnel.socketPath, 'GET /')).toBe('db:GET /');
        tunnel.close();
      } finally {
        capabilitiesMock.mockImplementation(getConnectionCapabilities);
      }
    });

    it('says what went wrong in words the connection test files under "tunnel"', async () => {
      const { id } = await addFake('token: good');
      const fail = async (c: ConnectionConfig) => {
        const err = await openTunnel(c).then(
          () => {
            throw new Error('the tunnel opened');
          },
          (e: unknown) => e as Error & { code?: string }
        );
        expect(err).toBeInstanceOf(Error);
        expect(err.code).toBe('KUBE_TUNNEL');
        expect(err.message).toMatch(/^Kubernetes tunnel:/);
        return err.message as string;
      };
      expect(await fail(config(id, { dialect: 'sqlite' }))).toMatch(
        /this kind of database cannot be reached through a cluster/
      );
      expect(await fail(config('nope'))).toMatch(/no longer exists/);
      expect(await fail(config(id, { kubeTunnel: { ...kubeTunnel(id), name: 'ghost' } }))).toMatch(
        /not found/
      );
      expect(await fail({ ...config(id), kubeTunnel: undefined, host: 'x' })).toMatch(/no cluster/);
    });

    it('keeps what the cluster said when it could not forward, so a database error can say why', async () => {
      const { id } = await addFake('token: good');
      // The pod exists, but nothing listens on its port: the forward reports that on its error channel.
      const closed = net.createServer();
      await new Promise<void>(r => closed.listen(0, '127.0.0.1', r));
      const closedPort = (closed.address() as net.AddressInfo).port;
      await new Promise(r => closed.close(r));
      server.forwardTo('data', 'db-1', 5432, closedPort);
      server.add('pods', {
        metadata: { name: 'db-1', namespace: 'data' },
        spec: { containers: [{ name: 'pg', ports: [{ containerPort: 5432 }] }] }
      });
      const tunnel = await openTunnel(
        config(id, { kubeTunnel: { ...kubeTunnel(id), name: 'db-1' } })
      );
      expect(await tunnel.problem()).toBeUndefined();
      void ask(tunnel.socketPath, 'select 1').catch(() => undefined);
      for (let i = 0; i < 50 && !(await tunnel.problem()); i++) {
        await new Promise(r => setTimeout(r, 40));
      }
      expect(await tunnel.problem()).toMatch(/^Nothing is listening on port \d+ in that pod\./);
      tunnel.close();
    });

    it("is not reachable through a cluster that is not this user's", async () => {
      const err = await openTunnel(config('someone-elses')).then(
        () => {
          throw new Error('the tunnel opened');
        },
        (e: unknown) => e as Error & { code?: string }
      );
      expect(err.message).toMatch(/no longer exists/);
    });
  });

  describe('changes', () => {
    const pod = {
      group: '',
      version: 'v1',
      resource: 'pods',
      kind: 'Pod',
      name: 'api-1',
      namespace: 'payments'
    };
    beforeEach(() => {
      server.add('pods', { metadata: { name: 'api-1', namespace: 'payments' } });
    });
    const patches = () =>
      server.requests.filter(r => r.method === 'PATCH' || r.method === 'DELETE');

    it('refuses every change on a read-only cluster, in the worker, and changes nothing', async () => {
      const { id } = await addFake('token: good', 'ro', { readOnly: true });
      for (const action of [
        { type: 'delete', ref: pod },
        { type: 'apply', ref: pod, yaml: 'a: b', original: 'a: b', dryRun: true },
        { type: 'scale', ref: { ...pod, resource: 'deployments', group: 'apps' }, replicas: 2 }
      ]) {
        const res = await call('kube:write', { id, action });
        expect(res.success, JSON.stringify(action)).toBe(false);
        expect(res.error).toMatch(/read-only/);
      }
      expect(patches()).toHaveLength(0);
    });

    it('changes a cluster that allows it', async () => {
      const { id } = await addFake('token: good', 'rw', { readOnly: false });
      const res = await call('kube:write', { id, action: { type: 'delete', ref: pod } });
      expect(res.success, JSON.stringify(res)).toBe(true);
      expect(res.data.summary).toBe('Deleted pod/api-1.');
    });

    it('asks a production cluster for its name, except to ask what a change would do', async () => {
      const { id } = await addFake('token: good', 'prod-cluster', {
        readOnly: false,
        environment: 'production'
      });
      for (const confirm of [undefined, 'prod', 'PROD-CLUSTER']) {
        const res = await call('kube:write', { id, action: { type: 'delete', ref: pod }, confirm });
        expect(res.success).toBe(false);
        expect(res.error).toMatch(/Type its name/);
      }
      expect(patches()).toHaveLength(0);
      const yaml = (await call('kube:object', { id, ref: pod, format: 'yaml' })).data as string;
      const dry = await call('kube:write', {
        id,
        action: { type: 'apply', ref: pod, yaml, original: yaml, dryRun: true }
      });
      expect(dry.success, JSON.stringify(dry)).toBe(true);
      const done = await call('kube:write', {
        id,
        action: { type: 'delete', ref: pod },
        confirm: ' prod-cluster '
      });
      expect(done.success, JSON.stringify(done)).toBe(true);
    });

    it('turning read-only on takes effect at once for a worker already running', async () => {
      const { id } = await addFake('token: good', 'flip2', { readOnly: false });
      await call('kube:connect', { id });
      await call('kube:update', { id, name: 'flip2', readOnly: true });
      const res = await call('kube:write', { id, action: { type: 'delete', ref: pod } });
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/read-only/);
    });

    it('rejects what is not an object, a count or a manifest', async () => {
      const { id } = await addFake('token: good', 'rw2', { readOnly: false });
      const bad = async (action: unknown) =>
        expect((await call('kube:write', { id, action })).success, JSON.stringify(action)).toBe(
          false
        );
      await bad({ type: 'delete', ref: { ...pod, name: '../etc' } });
      await bad({ type: 'delete', ref: { ...pod, namespace: 'A b' } });
      await bad({ type: 'delete' });
      await bad({ type: 'scale', ref: pod, replicas: 1.5 });
      await bad({ type: 'format-disk', ref: pod });
      await bad({ type: 'cordon', ref: { ...pod, resource: 'nodes', namespace: undefined } });
      await bad({ type: 'apply', ref: pod, yaml: 5, original: 'a: b', dryRun: true });
      await bad({ type: 'apply', ref: pod, yaml: 'a: b', dryRun: true });
      expect(patches()).toHaveLength(0);
    });

    it('accepts delete, apply and patch for system:node and mixed-case names, still rejecting traversal and colon namespaces', async () => {
      const { id } = await addFake('token: good', 'rw-names', { readOnly: false });
      server.add(
        'clusterroles',
        {
          metadata: { name: 'system:node' },
          rules: [{ apiGroups: [''], resources: ['nodes'], verbs: ['get'] }]
        },
        'rbac.authorization.k8s.io'
      );
      server.add(
        'widgets',
        {
          metadata: { name: 'MyWidget', namespace: 'payments' },
          spec: { foo: 'bar' }
        },
        'example.com'
      );

      const bad = async (action: unknown) => {
        const res = await call('kube:write', { id, action });
        expect(res.success, JSON.stringify(action)).toBe(false);
        expect(res.error).toMatch(/That is not an object/);
      };
      await bad({
        type: 'delete',
        ref: {
          group: 'rbac.authorization.k8s.io',
          version: 'v1',
          resource: 'clusterroles',
          kind: 'ClusterRole',
          name: '../x'
        }
      });
      await bad({
        type: 'delete',
        ref: {
          group: 'example.com',
          version: 'v1',
          resource: 'widgets',
          kind: 'Widget',
          namespace: 'bad:ns',
          name: 'MyWidget'
        }
      });

      const role = {
        group: 'rbac.authorization.k8s.io',
        version: 'v1',
        resource: 'clusterroles',
        kind: 'ClusterRole',
        name: 'system:node'
      };
      const widget = {
        group: 'example.com',
        version: 'v1',
        resource: 'widgets',
        kind: 'Widget',
        namespace: 'payments',
        name: 'MyWidget'
      };

      const roleYaml = (await call('kube:object', { id, ref: role, format: 'yaml' }))
        .data as string;
      const widgetYaml = (await call('kube:object', { id, ref: widget, format: 'yaml' }))
        .data as string;

      for (const action of [
        { type: 'apply', ref: role, yaml: roleYaml, original: roleYaml, dryRun: true },
        { type: 'patch', ref: role, patch: { metadata: { labels: { k: 'v' } } } },
        { type: 'delete', ref: role },
        { type: 'apply', ref: widget, yaml: widgetYaml, original: widgetYaml, dryRun: true },
        { type: 'patch', ref: widget, patch: { metadata: { labels: { k: 'v' } } } },
        { type: 'delete', ref: widget }
      ]) {
        const res = await call('kube:write', { id, action });
        expect(res.success, JSON.stringify(res)).toBe(true);
      }
    });

    it('does not take a dryRun that is not a boolean for the real thing', async () => {
      const { id } = await addFake('token: good', 'prod-dry', {
        readOnly: false,
        environment: 'production'
      });
      const yaml = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: sneaky\n';
      for (const dryRun of ['false', 'true', 0, 1, null]) {
        const res = await call('kube:write', {
          id,
          action: { type: 'create', yaml, namespace: 'payments', dryRun }
        });
        expect(res.success, String(dryRun)).toBe(false);
      }
      expect(server.creates).toHaveLength(0);
    });

    it('checks the shape of a patch and of a Secret key before the worker sees it', async () => {
      const { id } = await addFake('token: good', 'rw-shape', { readOnly: false });
      const secret = { ...pod, resource: 'secrets', kind: 'Secret', name: 'pg' };
      const bad = async (action: unknown) =>
        expect(
          (await call('kube:write', { id, action, confirmName: 'pg' })).success,
          JSON.stringify(action)
        ).toBe(false);
      await bad({ type: 'patch', ref: pod, patch: null });
      await bad({ type: 'patch', ref: pod, patch: [1] });
      await bad({ type: 'patch', ref: pod, patch: 'x' });
      await bad({ type: 'secret-set', ref: secret, key: '', value: 'x' });
      await bad({ type: 'secret-set', ref: secret, key: 'k', value: 5 });
      await bad({ type: 'secret-set', ref: secret, key: 'k', value: 'x'.repeat(1_048_577) });
      await bad({ type: 'secret-delete-key', ref: secret });
    });

    it('takes a cluster-wide object whose namespace is empty', async () => {
      const { id } = await addFake('token: good', 'rw3', { readOnly: false });
      server.add('nodes', { metadata: { name: 'n1' }, spec: {} });
      const node = {
        group: '',
        version: 'v1',
        resource: 'nodes',
        kind: 'Node',
        name: 'n1',
        namespace: ''
      };
      const res = await call('kube:write', {
        id,
        action: { type: 'cordon', ref: node, unschedulable: true }
      });
      expect(res.success, JSON.stringify(res)).toBe(true);
    });

    it("asks for a Secret's name to change one of its keys, and the cluster's too in production", async () => {
      server.add('secrets', { metadata: { name: 'pg', namespace: 'payments' }, data: {} });
      const secret = { ...pod, resource: 'secrets', kind: 'Secret', name: 'pg' };
      const action = { type: 'secret-set', ref: secret, key: 'password', value: 'x' };
      const rw = (await addFake('token: good', 'rw-secret', { readOnly: false })).id;
      for (const confirmName of [undefined, '', 'PG', 'other']) {
        const res = await call('kube:write', { id: rw, action, confirmName });
        expect(res.success).toBe(false);
        expect(res.error).toMatch(/Secret's name/);
      }
      const ok = await call('kube:write', { id: rw, action, confirmName: ' pg ' });
      expect(ok.success, JSON.stringify(ok)).toBe(true);
      expect(JSON.stringify(ok.data)).not.toContain('"x"');

      const prod = (
        await addFake('token: good', 'prod-secrets', { readOnly: false, environment: 'production' })
      ).id;
      const noCluster = await call('kube:write', { id: prod, action, confirmName: 'pg' });
      expect(noCluster.success).toBe(false);
      expect(noCluster.error).toMatch(/Type its name/);
      const both = await call('kube:write', {
        id: prod,
        action,
        confirm: 'prod-secrets',
        confirmName: 'pg'
      });
      expect(both.success, JSON.stringify(both)).toBe(true);
    });

    it('takes a drain that waits, and nothing out of range', async () => {
      const { id } = await addFake('token: good', 'rw-drain', { readOnly: false });
      server.add('nodes', { metadata: { name: 'n1' }, spec: {} });
      const node = { group: '', version: 'v1', resource: 'nodes', kind: 'Node', name: 'n1' };
      for (const waitSeconds of [-1, 601, Number.NaN]) {
        const res = await call('kube:write', {
          id,
          action: { type: 'drain', ref: node, waitSeconds }
        });
        expect(res.success, String(waitSeconds)).toBe(false);
      }
      const bad = await call('kube:write', {
        id,
        action: { type: 'drain', ref: node, waitSeconds: 5 },
        progressId: 'not a uuid!'
      });
      expect(bad.success).toBe(false);
      expect(bad.error).toMatch(/progress id/);
      const ok = await call('kube:write', {
        id,
        action: { type: 'drain', ref: node, waitSeconds: 5 },
        progressId: '2b1f6c4e-0d1c-4c3e-9a55-6f0d9d3c8a11'
      });
      expect(ok.success, JSON.stringify(ok)).toBe(true);
    });

    it('creates objects, checking the namespace and the size first', async () => {
      const { id } = await addFake('token: good', 'rw-create', { readOnly: false });
      const yaml = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made\n';
      const dry = await call('kube:write', {
        id,
        action: { type: 'create', yaml, namespace: 'payments', dryRun: true }
      });
      expect(dry.success, JSON.stringify(dry)).toBe(true);
      const bad = await call('kube:write', {
        id,
        action: { type: 'create', yaml, namespace: 'A b', dryRun: false }
      });
      expect(bad.success).toBe(false);
      const big = await call('kube:write', {
        id,
        action: { type: 'create', yaml: 'x'.repeat(2_000_001), dryRun: false }
      });
      expect(big.success).toBe(false);
      const made = await call('kube:write', {
        id,
        action: { type: 'create', yaml, namespace: 'payments', dryRun: false }
      });
      expect(made.data.summary).toBe('Created configmap/made.');
    });

    it('asks a production cluster for its name to create, not to ask whether it would work', async () => {
      const { id } = await addFake('token: good', 'prod-create', {
        readOnly: false,
        environment: 'production'
      });
      const yaml = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made\n';
      const create = (dryRun: boolean, confirm?: string) =>
        call('kube:write', {
          id,
          action: { type: 'create', yaml, namespace: 'payments', dryRun },
          confirm
        });
      expect((await create(true)).success).toBe(true);
      expect((await create(false)).error).toMatch(/Type its name/);
      expect((await create(false, 'prod-create')).success).toBe(true);
    });

    it("will not change a cluster that is not this user's", async () => {
      const res = await call('kube:write', { id: 'nope', action: { type: 'delete', ref: pod } });
      expect(res.success).toBe(false);
    });
  });

  describe('ports on this computer', () => {
    const target = { namespace: 'payments', kind: 'pod', name: 'api-1' };

    it('saves, lists, replaces and removes forwards, for this cluster only', async () => {
      const a = (await addFake('token: good', 'fw-a', { readOnly: false })).id;
      const b = (await addFake('token: good', 'fw-b', { readOnly: false })).id;
      const saved = await call('kube:forward-saved-save', {
        id: a,
        forward: { name: ' web ', target, pairs: [{ local: 8080, remote: 80 }] }
      });
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      expect(saved.data).toMatchObject({ name: 'web', pairs: [{ local: 8080, remote: 80 }] });
      expect((await call('kube:forward-saved-list', { id: a })).data).toHaveLength(1);
      expect((await call('kube:forward-saved-list', { id: b })).data).toHaveLength(0);

      await call('kube:forward-saved-save', {
        id: a,
        forward: { id: saved.data.id, name: 'web2', target, pairs: [{ local: 0, remote: 'http' }] }
      });
      const list = (await call('kube:forward-saved-list', { id: a })).data;
      expect(list).toEqual([
        expect.objectContaining({ name: 'web2', pairs: [{ local: 0, remote: 'http' }] })
      ]);

      await call('kube:forward-saved-remove', { id: a, forwardId: saved.data.id });
      expect((await call('kube:forward-saved-list', { id: a })).data).toEqual([]);
    });

    it('refuses a forward that is not one', async () => {
      const { id } = await addFake('token: good', 'fw-c', { readOnly: false });
      const save = (forward: unknown) => call('kube:forward-saved-save', { id, forward });
      expect((await save({ name: '', target, pairs: [{ local: 0, remote: 80 }] })).success).toBe(
        false
      );
      expect(
        (await save({ name: 'x'.repeat(81), target, pairs: [{ local: 0, remote: 80 }] })).success
      ).toBe(false);
      expect((await save({ name: 'x', target, pairs: [] })).success).toBe(false);
      expect(
        (await save({ name: 'x', target, pairs: [{ local: 99999, remote: 80 }] })).success
      ).toBe(false);
      expect(
        (
          await save({
            name: 'x',
            target: { ...target, name: '../x' },
            pairs: [{ local: 0, remote: 80 }]
          })
        ).success
      ).toBe(false);
    });

    it('will not open the browser on a port that is not being forwarded', async () => {
      const { id } = await addFake('token: good', 'fw-d', { readOnly: false });
      const res = await call('kube:forward-open-browser', { id, forwardId: 'x', port: 8080 });
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/not being forwarded/);
    });

    it('lists nothing for a cluster that is not open, without connecting it', async () => {
      const { id } = await addFake('token: good', 'fw-e', { readOnly: false });
      const before = server.requests.length;
      expect((await call('kube:forward-list', { id })).data).toEqual([]);
      expect(server.requests.length).toBe(before);
    });
  });

  describe('a cluster terminal', () => {
    const window = (id: number) => ({
      sender: { id, once: vi.fn(), on: vi.fn(), isDestroyed: () => false }
    });
    beforeEach(() => {
      vi.mocked(terminalManager.open).mockClear();
      vi.mocked(terminalManager.closeForCluster).mockClear();
      vi.mocked(terminalManager.ownsFor).mockReturnValue(false);
    });
    afterEach(() => vi.restoreAllMocks());

    const open = (id: string, confirm?: string) =>
      call('kube:terminal-open', { id, cols: 80, rows: 24, confirm }, window(1));

    it('is off until this device turns it on, and the switch is local to the device', async () => {
      const { id } = await addFake('token: good', 't-off', { readOnly: false });
      expect((await open(id)).error).toMatch(/off for this cluster on this device/);
      expect((await call('kube:terminal-status', { id })).data).toEqual({ enabled: false });
      await call('kube:terminal-enable', { id, enabled: true });
      expect((await call('kube:terminal-status', { id })).data).toEqual({ enabled: true });
      const row = localDb().prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<
        string,
        unknown
      >;
      expect(JSON.stringify(row)).not.toMatch(/terminal/);
      expect(terminalManager.open).not.toHaveBeenCalled();
    });

    it('says in its status that a production cluster needs its name', async () => {
      const { id } = await addFake('token: good', 't-status-prod', {
        readOnly: false,
        environment: 'production'
      });
      expect((await call('kube:terminal-status', { id })).data).toEqual({
        enabled: false,
        production: true
      });
    });

    it('is refused on a read-only cluster, even with the switch on', async () => {
      const { id } = await addFake('token: good', 't-ro', { readOnly: true });
      await call('kube:terminal-enable', { id, enabled: true });
      const res = await open(id);
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/read-only/);
      expect((await call('kube:terminal-status', { id })).data.refused).toMatch(/read-only/);
      expect(terminalManager.open).not.toHaveBeenCalled();
    });

    it('asks a production cluster for its name, then opens for the window that asked', async () => {
      const { id } = await addFake('token: good', 't-prod', {
        readOnly: false,
        environment: 'production'
      });
      await call('kube:terminal-enable', { id, enabled: true });
      for (const confirm of [undefined, '', 'prod', 'T-PROD']) {
        expect((await open(id, confirm)).error).toMatch(/Type its name/);
      }
      expect(terminalManager.open).not.toHaveBeenCalled();
      const res = await open(id, ' t-prod ');
      expect(res.success, JSON.stringify(res)).toBe(true);
      expect(res.data).toEqual({ streamId: 'term-1' });
      expect(terminalManager.open).toHaveBeenCalledWith(
        1,
        id,
        't-prod',
        expect.stringContaining('apiVersion'),
        expect.objectContaining({ cols: 80, rows: 24 })
      );
    });

    it('sends write, resize and stop of a terminal to the terminal manager, not the worker', async () => {
      const { id } = await addFake('token: good', 't-stream', { readOnly: false });
      vi.mocked(terminalManager.ownsFor).mockImplementation(
        (_cluster, streamId) => streamId === 'term-1'
      );
      await call('kube:stream-write', { id, streamId: 'term-1', data: 'ls\n' }, window(1));
      await call('kube:stream-resize', { id, streamId: 'term-1', cols: 100, rows: 30 }, window(1));
      await call('kube:stream-stop', { id, streamId: 'term-1' }, window(1));
      expect(terminalManager.write).toHaveBeenCalledWith(1, 'term-1', 'ls\n');
      expect(terminalManager.resize).toHaveBeenCalledWith(1, 'term-1', 100, 30);
      expect(terminalManager.stop).toHaveBeenCalledWith(1, 'term-1');
    });

    it('does not let a call that names another cluster reach a terminal', async () => {
      const { id } = await addFake('token: good', 't-other', { readOnly: false });
      vi.mocked(terminalManager.ownsFor).mockImplementation(
        (clusterId, streamId) => clusterId === 'some-other-id' && streamId === 'term-1'
      );
      vi.mocked(terminalManager.write).mockClear();
      await call('kube:stream-write', { id, streamId: 'term-1', data: 'x' }, window(1));
      expect(terminalManager.write).not.toHaveBeenCalled();
    });

    it('refuses a size that is not a number before it reaches the terminal', async () => {
      const { id } = await addFake('token: good', 't-size', { readOnly: false });
      await call('kube:terminal-enable', { id, enabled: true });
      const res = await call('kube:terminal-open', { id, cols: Number.NaN, rows: 24 }, window(1));
      expect(res.success).toBe(false);
      expect(terminalManager.open).not.toHaveBeenCalled();
    });

    it("closes the cluster's shells when it is removed, disconnected or turned read-only", async () => {
      const { id } = await addFake('token: good', 't-close', { readOnly: false });
      await call('kube:disconnect', { id });
      expect(terminalManager.closeForCluster).toHaveBeenLastCalledWith(id);
      vi.mocked(terminalManager.closeForCluster).mockClear();
      await call('kube:update', { id, name: 't-close', readOnly: false });
      expect(terminalManager.closeForCluster).not.toHaveBeenCalled();
      await call('kube:update', { id, name: 't-close', readOnly: true });
      expect(terminalManager.closeForCluster).toHaveBeenCalledWith(id);
      vi.mocked(terminalManager.closeForCluster).mockClear();
      await call('kube:remove', { id });
      expect(terminalManager.closeForCluster).toHaveBeenCalledWith(id);
    });
  });

  describe('a local kubectl', () => {
    let started: Array<{ args: string[]; kubeconfig: string }>;
    beforeEach(() => {
      started = [];
      vi.spyOn(kubectlRunner, 'installed').mockReturnValue('/usr/bin/kubectl');
      vi.spyOn(kubectlRunner, 'start').mockImplementation((_owner, _id, kubeconfig, args) => {
        started.push({ args, kubeconfig });
        return 'run-1';
      });
    });
    afterEach(() => vi.restoreAllMocks());

    const start = (id: string, line: string, confirm?: string) =>
      call('kube:kubectl-start', { id, line, confirm });

    it('is off until this device turns it on, and the switch is local to the device', async () => {
      const { id } = await addFake('token: good', 'k-off', { readOnly: false });
      expect((await start(id, 'get pods')).error).toMatch(/off for this cluster on this device/);
      expect((await call('kube:kubectl-status', { id })).data).toMatchObject({
        installed: true,
        enabled: false
      });
      await call('kube:kubectl-enable', { id, enabled: true });
      expect((await call('kube:kubectl-status', { id })).data.enabled).toBe(true);
      // It is not part of the cluster row, so nothing about it can sync.
      const row = localDb().prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<
        string,
        unknown
      >;
      expect(JSON.stringify(row)).not.toMatch(/kubectl/);
      expect(localDb().prepare('SELECT COUNT(*) AS n FROM kube_local_flags').get()).toEqual({
        n: 1
      });
      await call('kube:kubectl-enable', { id, enabled: false });
      expect(localDb().prepare('SELECT COUNT(*) AS n FROM kube_local_flags').get()).toEqual({
        n: 0
      });
    });

    it('runs a command with the cluster’s kubeconfig, and passes the arguments split', async () => {
      const { id } = await addFake('token: good', 'k-on', { readOnly: false });
      await call('kube:kubectl-enable', { id, enabled: true });
      const res = await start(id, 'kubectl -n "my ns" get pods');
      expect(res.success, JSON.stringify(res)).toBe(true);
      expect(res.data).toEqual({ streamId: 'run-1' });
      expect(started[0].args).toEqual(['-n', 'my ns', 'get', 'pods']);
      expect(started[0].kubeconfig).toContain('apiVersion: v1');
    });

    it('refuses what is not allowed before anything runs', async () => {
      const { id } = await addFake('token: good', 'k-bad', { readOnly: false });
      await call('kube:kubectl-enable', { id, enabled: true });
      for (const line of [
        'config view --raw',
        'exec -it p -- sh',
        'get pods --kubeconfig=/x',
        'evil x',
        ''
      ]) {
        expect((await start(id, line)).success, line).toBe(false);
      }
      expect(started).toEqual([]);
    });

    it('lets a read-only cluster only look', async () => {
      const { id } = await addFake('token: good', 'k-ro', { readOnly: true });
      await call('kube:kubectl-enable', { id, enabled: true });
      expect((await start(id, 'delete pod x')).error).toMatch(/read-only/);
      expect((await start(id, 'get pods')).success).toBe(true);
    });

    it('asks a production cluster for its name', async () => {
      const { id } = await addFake('token: good', 'k-prod', {
        readOnly: false,
        environment: 'production'
      });
      await call('kube:kubectl-enable', { id, enabled: true });
      expect((await start(id, 'get pods')).error).toMatch(/Type its name/);
      expect((await start(id, 'get pods', 'k-prod')).success).toBe(true);
    });

    it('says so when kubectl is not installed', async () => {
      vi.mocked(kubectlRunner.start).mockImplementation(() => {
        throw new Error('kubectl is not installed (or not on your PATH).');
      });
      const { id } = await addFake('token: good', 'k-none', { readOnly: false });
      await call('kube:kubectl-enable', { id, enabled: true });
      expect((await start(id, 'get pods')).error).toMatch(/not installed/);
    });

    it('is stopped by the stream-stop call, by the window that started it only', async () => {
      const stop = vi.spyOn(kubectlRunner, 'stop').mockImplementation(() => undefined);
      const { id } = await addFake('token: good', 'k-stop', { readOnly: false });
      await call('kube:stream-stop', { id, streamId: 'run-1' });
      expect(stop).toHaveBeenCalledWith(1, 'run-1');
    });

    it('cannot be turned on or run for a cluster that is not this user’s', async () => {
      expect((await call('kube:kubectl-enable', { id: 'nope', enabled: true })).success).toBe(
        false
      );
      expect((await start('nope', 'get pods')).success).toBe(false);
    });
  });

  describe('logs and shells', () => {
    const pod = { namespace: 'payments', name: 'api-1' };
    const logs = { container: 'api', follow: false, previous: false, timestamps: false };
    const shell = { container: 'api', command: ['/bin/sh'], cols: 80, rows: 24 };
    const window = (id: number) => ({
      sender: { id, once: vi.fn(), on: vi.fn(), isDestroyed: () => false }
    });
    const text = () =>
      delivered.flatMap(d => (d.batch.kind === 'data' ? [d.batch.data] : [])).join('');
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 20));
      expect(done()).toBe(true);
    };
    beforeEach(() => {
      server.add('pods', { metadata: { name: 'api-1', namespace: 'payments' } });
      server.setLog('payments', 'api-1', 'line one\nline two\n');
    });

    it('delivers a log to the window that asked, and stops it with the window', async () => {
      const { id } = await addFake('token: good');
      const sender = window(5);
      const started = await call('kube:logs-start', { id, pod, options: logs }, sender);
      expect(started.success, JSON.stringify(started)).toBe(true);
      await until(() => text() === 'line one\nline two\n');
      expect(delivered.every(d => d.ownerId === 5)).toBe(true);
      expect(delivered[0].batch).toMatchObject({ id, streamId: started.data.streamId });
      expect(sender.sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function));
    });

    it('refuses a shell on a read-only cluster, however it is asked', async () => {
      const { id } = await addFake('token: good', 'ro', { readOnly: true });
      const res = await call('kube:exec-start', { id, pod, options: shell }, window(1));
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/read-only/);
      expect(server.execs).toHaveLength(0);
      // Reading its log is allowed on a read-only cluster.
      const read = await call('kube:logs-start', { id, pod, options: logs }, window(1));
      expect(read.success).toBe(true);
    });

    it('opens a shell on a cluster that allows it, for the window that asked only', async () => {
      const { id } = await addFake('token: good', 'rw', { readOnly: false });
      const started = await call('kube:exec-start', { id, pod, options: shell }, window(1));
      expect(started.success, JSON.stringify(started)).toBe(true);
      const { streamId } = started.data;
      await until(() => text().includes('connected'));
      await call('kube:stream-write', { id, streamId, data: 'whoami\n' }, window(2));
      await call('kube:stream-write', { id, streamId, data: 'ls\n' }, window(1));
      await until(() => server.execs[0]?.stdin.length === 1);
      expect(server.execs[0].stdin.join('')).toBe('ls\n');
      await call('kube:stream-resize', { id, streamId, cols: 120, rows: 40 }, window(1));
      await until(() => server.execs[0].resizes.length >= 1);
      await call('kube:stream-stop', { id, streamId }, window(2));
      expect(server.execs[0].socket.readyState).toBe(1);
      await call('kube:stream-stop', { id, streamId }, window(1));
      await until(() => server.execs[0].socket.readyState >= 2);
    });

    it('asks a production cluster for its name before a shell', async () => {
      const { id } = await addFake('token: good', 'prod-cluster', {
        readOnly: false,
        environment: 'production'
      });
      for (const confirm of [undefined, '', 'prod', 'PROD-CLUSTER']) {
        const res = await call('kube:exec-start', { id, pod, options: shell, confirm }, window(1));
        expect(res.success).toBe(false);
        expect(res.error).toMatch(/Type its name/);
      }
      expect(server.execs).toHaveLength(0);
      const res = await call(
        'kube:exec-start',
        { id, pod, options: shell, confirm: ' prod-cluster ' },
        window(1)
      );
      expect(res.success, JSON.stringify(res)).toBe(true);
    });

    it('turning read-only on closes a worker that was started without it', async () => {
      const { id } = await addFake('token: good', 'flip', { readOnly: false });
      await call('kube:connect', { id });
      expect(kubeSessions.has(id)).toBe(true);
      await call('kube:update', { id, name: 'flip', readOnly: true });
      expect(kubeSessions.has(id)).toBe(false);
      const res = await call('kube:exec-start', { id, pod, options: shell }, window(1));
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/read-only/);
    });

    it('keeps the worker, and its streams, when only the name changes', async () => {
      const { id } = await addFake('token: good', 'same', { readOnly: false });
      await call('kube:connect', { id });
      await call('kube:update', { id, name: 'renamed', readOnly: false });
      expect(kubeSessions.has(id)).toBe(true);
    });

    it('rejects what is not a pod, a container, a command or a size', async () => {
      const { id } = await addFake('token: good', 'rw', { readOnly: false });
      const bad = async (channel: IpcChannel, req: Record<string, unknown>) => {
        const res = await call(channel, { id, pod, options: shell, ...req }, window(1));
        expect(res.success, `${channel} ${JSON.stringify(req)}`).toBe(false);
      };
      await bad('kube:exec-start', { pod: { namespace: '../x', name: 'p' } });
      await bad('kube:exec-start', { options: { ...shell, container: '' } });
      await bad('kube:exec-start', { options: { ...shell, command: [] } });
      await bad('kube:exec-start', { options: { ...shell, command: [1] } });
      await bad('kube:exec-start', { options: { ...shell, cols: 0 } });
      await bad('kube:exec-start', { options: { ...shell, rows: 99999 } });
      await bad('kube:logs-start', { options: { ...logs, container: '' } });
      expect(server.execs).toHaveLength(0);
    });

    it("will not start a stream for a cluster that is not this user's", async () => {
      const res = await call('kube:logs-start', { id: 'nope', pod, options: logs }, window(1));
      expect(res.success).toBe(false);
    });
  });

  describe('the search index', () => {
    it('reads the names of what the cluster holds, never a Secret, and finds them from any cluster', async () => {
      const { id } = await addFake('token: good');
      server.add('pods', { metadata: { name: 'api-1', namespace: 'payments' } });
      server.add('secrets', {
        metadata: { name: 'pg-credentials', namespace: 'payments' },
        data: { password: 'aHVudGVyMg==' }
      });
      server.add('events', { metadata: { name: 'ev', namespace: 'payments' } });

      const run = await call('kube:index-run', { id });
      expect(run.success, JSON.stringify(run)).toBe(true);
      expect(run.data.count).toBeGreaterThan(0);

      const found = await call('kube:index-search', { query: 'api' });
      expect(found.data.map(h => `${h.kind}:${h.name}`)).toContain('Pod:api-1');
      expect(found.data.find(h => h.name === 'api-1')).toMatchObject({
        clusterId: id,
        clusterName: 'fake',
        namespace: 'payments'
      });
      // Secrets are not read into the index, and neither are events.
      expect((await call('kube:index-search', { query: 'pg-credentials' })).data).toEqual([]);
      expect(
        (await call('kube:index-search', { query: 'ev' })).data.filter(h => h.kind === 'Event')
      ).toEqual([]);
      // Nothing it asked the server for was a Secret or its data.
      expect(server.requests.some(r => r.path.endsWith('/secrets'))).toBe(false);
    });

    it('reads a cluster by itself when it connects, once, and not again while it is fresh', async () => {
      const { id } = await addFake('token: good');
      server.add('pods', { metadata: { name: 'auto-1', namespace: 'payments' } });
      await call('kube:connect', { id });
      for (let i = 0; i < 100; i++) {
        if ((await call('kube:index-search', { query: 'auto-1' })).data.length) break;
        await new Promise(r => setTimeout(r, 30));
      }
      expect((await call('kube:index-search', { query: 'auto-1' })).data).toHaveLength(1);

      const reads = server.requests.filter(r =>
        r.accept.includes('PartialObjectMetadataList')
      ).length;
      kubeSessions.close(id);
      await call('kube:connect', { id });
      await new Promise(r => setTimeout(r, 200));
      expect(
        server.requests.filter(r => r.accept.includes('PartialObjectMetadataList')).length
      ).toBe(reads);
    });

    it("forgets a cluster's names with the cluster", async () => {
      const { id } = await addFake('token: good');
      server.add('pods', { metadata: { name: 'gone-soon', namespace: 'payments' } });
      await call('kube:index-run', { id });
      expect((await call('kube:index-search', { query: 'gone-soon' })).data).toHaveLength(1);
      await call('kube:remove', { id });
      expect((await call('kube:index-search', { query: 'gone-soon' })).data).toEqual([]);
      expect(localDb().prepare('SELECT COUNT(*) n FROM kube_index').get()).toEqual({ n: 0 });
    });

    it("will not index a cluster that is not this user's", async () => {
      const { id } = await addFake('token: good');
      ownerMock.getOwnerId.mockReturnValue('someone-else');
      const res = await call('kube:index-run', { id });
      expect(res.success).toBe(false);
      expect(res.error).toBe('This cluster no longer exists.');
    });
  });

  describe('credential plugins', () => {
    let dir: string;
    let script: string;
    let user: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'kube-plugin-'));
      script = join(dir, 'auth.mjs');
      writeFileSync(
        script,
        `console.log(JSON.stringify({apiVersion:'client.authentication.k8s.io/v1',kind:'ExecCredential',status:{token:'good',expirationTimestamp:new Date(Date.now()+3600000).toISOString()}}));`
      );
      user = `exec:\n  apiVersion: client.authentication.k8s.io/v1\n  command: '${process.execPath}'\n  args: ['${script}']`;
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('stops for approval, refuses a hash it was not shown, then runs the plugin once approved', async () => {
      const { id } = await addFake(user);

      const first = await call('kube:connect', { id });
      expect(first.data.ok).toBe(false);
      expect(first.data.steps.at(-1)).toMatchObject({ id: 'plugin', state: 'needs-approval' });
      expect(first.data.pendingExec).toMatchObject({ command: process.execPath });
      expect(kubeSessions.has(id)).toBe(false);
      expect(server.requests).toHaveLength(0);

      const wrong = await call('kube:trust-exec', { id, hash: 'f'.repeat(64) });
      expect(wrong.success).toBe(false);
      expect(wrong.error).toMatch(/not the credential plugin/);
      expect((await call('kube:connect', { id })).data.ok).toBe(false);

      const trusted = await call('kube:trust-exec', { id, hash: first.data.pendingExec?.hash });
      expect(trusted.success).toBe(true);
      const second = await call('kube:connect', { id });
      expect(second.data.ok, JSON.stringify(second.data)).toBe(true);
      expect(second.data.steps[1]).toMatchObject({ id: 'plugin', state: 'ok' });
    });

    it('tests a cluster that is not saved yet, and carries an approval over to the saved one', async () => {
      const id = 'dialog-allocated-id';
      const { handle } = await preview(server.kubeconfig(user));
      const imported = { handle, contextName: 'fake' };

      const asked = await call('kube:test', { id, import: imported });
      expect(asked.data.pendingExec).toBeDefined();
      await call('kube:trust-exec', { id, hash: asked.data.pendingExec?.hash, import: imported });
      const done = await call('kube:test', { id, import: imported });
      expect(done.data.ok, JSON.stringify(done.data)).toBe(true);
      // A test leaves nothing running.
      expect(kubeSessions.has(id)).toBe(false);

      const saved = await call('kube:add', { id, name: 'plugin cluster', import: imported });
      expect(saved.success).toBe(true);
      expect((await call('kube:connect', { id })).data.ok).toBe(true);
    });

    it('keeps an approval given while testing the new credentials, when they are then saved', async () => {
      const { id } = await addFake('token: good');
      const other = join(dir, 'other.mjs');
      writeFileSync(other, readFileSync(script));
      const next = user.replace(script, other);
      const { handle } = await preview(server.kubeconfig(next));
      const imported = { handle, contextName: 'fake' };

      const asked = await call('kube:test', { id, import: imported });
      await call('kube:trust-exec', { id, hash: asked.data.pendingExec?.hash, import: imported });
      expect((await call('kube:test', { id, import: imported })).data.ok).toBe(true);

      await call('kube:update', { id, name: 'x', import: imported });
      const connected = await call('kube:connect', { id });
      expect(connected.data.ok, JSON.stringify(connected.data)).toBe(true);
    });

    it('does not save what a linked file now says until the plugin it names is approved', async () => {
      const file = join(dir, 'config');
      writeFileSync(file, server.kubeconfig('token: good'));
      const imported = await call('kube:import-preview', { source: { type: 'file', path: file } });
      const handle = imported.data.handle;
      const saved = await call('kube:add', {
        name: 'linked',
        import: { handle, contextName: 'fake' },
        credentialSource: 'linked'
      });
      const id = saved.data.id;
      expect(saved.data.credentialSource).toBe('linked');
      const sealedNow = () =>
        JSON.parse(decryptPayload(JSON.parse(rowOf(id).encryptedPayload), KEY))
          .kubeconfig as string;
      const before = sealedNow();
      expect((await call('kube:connect', { id })).data.ok).toBe(true);
      kubeSessions.close(id);

      // The file is changed to run a command: nothing about that is trusted yet.
      writeFileSync(file, server.kubeconfig(user));
      const asked = await call('kube:connect', { id });
      expect(asked.data.pendingExec).toBeDefined();
      expect(sealedNow()).toBe(before);

      await call('kube:trust-exec', { id, hash: asked.data.pendingExec?.hash });
      expect((await call('kube:connect', { id })).data.ok).toBe(true);
      expect(sealedNow()).not.toBe(before);
      expect(sealedNow()).toContain('exec');
    });

    it('asks again when the saved credentials are replaced by a different plugin', async () => {
      const { id } = await addFake(user);
      const first = await call('kube:connect', { id });
      await call('kube:trust-exec', { id, hash: first.data.pendingExec?.hash });
      expect((await call('kube:connect', { id })).data.ok).toBe(true);

      const other = user.replace('auth.mjs', 'other.mjs');
      const { handle } = await preview(server.kubeconfig(other));
      await call('kube:update', { id, name: 'x', import: { handle, contextName: 'fake' } });
      const again = await call('kube:connect', { id });
      expect(again.data.ok).toBe(false);
      expect(again.data.pendingExec).toBeDefined();
    });
  });

  describe('Prometheus IPC channels', () => {
    it('validates target, provider, range and pathPrefix on kube:prom-range', async () => {
      const { id } = await addFake('token: good');

      // Invalid provider
      const badProvider = await call('kube:prom-range', {
        id,
        provider: 'bad-provider',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'namespace', namespace: 'default' }
      });
      expect(badProvider.success).toBe(false);
      expect(badProvider.error).toContain('Unknown Prometheus provider');

      // Invalid pathPrefix with ..
      const badPrefix = await call('kube:prom-range', {
        id,
        provider: 'auto',
        useHttps: false,
        pathPrefix: '/foo/../bar',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'namespace', namespace: 'default' }
      });
      expect(badPrefix.success).toBe(false);
      expect(badPrefix.error).toContain('Invalid pathPrefix');

      // Hostile namespace name
      const badNs = await call('kube:prom-range', {
        id,
        provider: 'auto',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'namespace', namespace: 'evil"ns' }
      });
      expect(badNs.success).toBe(false);
      expect(badNs.error).toContain('That is not a valid namespace');

      // Hostile pod name
      const badPod = await call('kube:prom-range', {
        id,
        provider: 'auto',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false,
        range: '1h',
        target: { kind: 'pods', namespace: 'default', pods: ['good-pod', 'evil\\pod'] }
      });
      expect(badPod.success).toBe(false);
      expect(badPod.error).toContain('That is not a valid pod');
    });

    it('validates provider and pathPrefix on kube:prom-test', async () => {
      const { id } = await addFake('token: good');

      const badProvider = await call('kube:prom-test', {
        id,
        provider: 'not-a-provider',
        useHttps: false,
        pathPrefix: '',
        filterEmptyContainers: false
      });
      expect(badProvider.success).toBe(false);
      expect(badProvider.error).toContain('Unknown Prometheus provider');

      const badPrefix = await call('kube:prom-test', {
        id,
        provider: 'auto',
        useHttps: false,
        pathPrefix: '/has?query',
        filterEmptyContainers: false
      });
      expect(badPrefix.success).toBe(false);
      expect(badPrefix.error).toContain('Invalid pathPrefix');
    });
  });

  describe('reachability', () => {
    it('kube:reachability-get returns ok for a saved cluster nobody has probed', async () => {
      const { id } = await addCluster();
      const res = await call('kube:reachability-get', { id });
      expect(res.success).toBe(true);
      expect(res.data).toEqual({ id, ok: true, since: expect.any(Number) });
    });

    it('kube:reachability-get and kube:visible refuse a cluster that is not saved', async () => {
      expect((await call('kube:reachability-get', { id: 'nope' })).success).toBe(false);
      expect((await call('kube:visible', { id: 'nope', visible: true })).success).toBe(false);
    });

    it('kube:visible wires the owner to visibility tracking', async () => {
      const windowId = 99;
      const ownerSender = {
        id: windowId,
        once: vi.fn(),
        on: vi.fn(),
        isDestroyed: () => false
      };

      const { id } = await addCluster();
      const res = await call('kube:visible', { id, visible: true }, { sender: ownerSender });
      expect(res.success).toBe(true);
      expect(ownerSender.once).toHaveBeenCalledWith('destroyed', expect.any(Function));

      kubeSessions.dropOwner(windowId);
      const res2 = await call('kube:visible', { id, visible: false }, { sender: ownerSender });
      expect(res2.success).toBe(true);
    });

    it('the event is sent to every open window and skips destroyed ones', async () => {
      const send1 = vi.fn();
      const send2 = vi.fn();
      const sendDestroyed = vi.fn();

      mockWindows.push(
        {
          isDestroyed: () => false,
          webContents: { id: 10, isDestroyed: () => false, send: send1 }
        },
        {
          isDestroyed: () => false,
          webContents: { id: 20, isDestroyed: () => false, send: send2 }
        },
        {
          isDestroyed: () => true,
          webContents: { id: 30, isDestroyed: () => true, send: sendDestroyed }
        }
      );

      // Trigger reachability change on tracker directly (which invokes deliverReachability registered by registerKubeHandlers)
      kubeSessions.tracker.record('c-broadcast', { ok: false, error: { reason: 'ETIMEDOUT' } });
      kubeSessions.tracker.record('c-broadcast', { ok: false, error: { reason: 'ETIMEDOUT' } });

      expect(send1).toHaveBeenCalledWith(
        'kube:reachability',
        expect.objectContaining({
          id: 'c-broadcast',
          ok: false
        })
      );
      expect(send2).toHaveBeenCalledWith(
        'kube:reachability',
        expect.objectContaining({
          id: 'c-broadcast',
          ok: false
        })
      );
      expect(sendDestroyed).not.toHaveBeenCalled();

      mockWindows.length = 0;
    });
  });
});
