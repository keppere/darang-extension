import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

/** What `handle()` wraps around a handler's result. */
interface IpcEnvelope {
  success: boolean;
  data?: unknown;
  error?: string;
}
const ipcHandlers = new Map<string, (req: unknown, event?: unknown) => Promise<IpcEnvelope>>();
vi.mock('electron', () => ({
  app: { on: vi.fn(), getPath: () => '/tmp', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: vi.fn(
      (channel: string, fn: (req: unknown, event?: unknown) => Promise<IpcEnvelope>) => {
        ipcHandlers.set(channel, fn);
      }
    )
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
  syncMock: {
    triggerSync: vi.fn(),
    waitForSyncIdle: vi.fn(async () => {})
  }
}));
vi.mock('@electron/services/SyncService', () => ({
  syncService: syncMock,
  currentSyncProblem: () => undefined,
  onSyncCycleEnd: vi.fn()
}));

vi.mock('./SshSessionManager', () => ({
  sshSessionManager: {
    closeHost: vi.fn(),
    closeSession: vi.fn(),
    openSession: vi.fn()
  }
}));

import { registerSshHandlers } from './handlers';
import { createExtensionIpc } from '@host/main/ipc';
import { manifest } from '../manifest';
import { secretKeyService } from '@host/main/sealedConnections';
import {
  EXTENSION_CONNECTION_KINDS_SQL,
  EXTENSION_TABLES_SQL,
  recordExtensionConnectionKinds,
  recordExtensionTables
} from '@host/main/testing/extensionTables';

const OLD_KEY = 'old-master-key';
const NEW_KEY = 'new-master-key';
const USER = 'user-1';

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

describe('ssh.handler rotation lock hooks', () => {
  beforeEach(() => {
    ipcHandlers.clear();
    secretsStore.clear();
    ownerMock.getOwnerId.mockReset().mockReturnValue(USER);
    syncMock.waitForSyncIdle.mockReset().mockResolvedValue(undefined);
    dbRef.db = makeDb();
    registerSshHandlers(createExtensionIpc(manifest));
  });

  it('registers handlers for ssh:add, ssh:update, and ssh:remove', () => {
    expect(ipcHandlers.get('ssh:add')).toBeDefined();
    expect(ipcHandlers.get('ssh:update')).toBeDefined();
    expect(ipcHandlers.get('ssh:remove')).toBeDefined();
  });

  it('ssh:add invoked mid-rotation does not read secret key until rotation ends (seals under NEW key)', async () => {
    await secretKeyService.setSecretKey(OLD_KEY);

    const payload = (await import('@host/main/testing/crypto')).encryptPayload(
      JSON.stringify({ host: 'ssh.example.com', auth: { method: 'password', password: 'old' } }),
      OLD_KEY
    );
    localDb()
      .prepare(
        'INSERT INTO connections (id, userId, name, dialect, encryptedPayload, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?)'
      )
      .run('ssh1', USER, 'ssh1', 'ssh', JSON.stringify(payload), 'now', 'now');

    let gateResolve!: () => void;
    const gate = new Promise<void>(res => {
      gateResolve = res;
    });

    const origSetSecretKey = secretKeyService.setSecretKey.bind(secretKeyService);
    let rotationParked = false;
    vi.spyOn(secretKeyService, 'setSecretKey').mockImplementationOnce(async key => {
      rotationParked = true;
      await gate;
      return origSetSecretKey(key);
    });

    const { changeSecretKey, isRotating } = await import('@electron/services/MasterKeyService');
    const rotationPromise = changeSecretKey(NEW_KEY, USER);

    while (!rotationParked) {
      await new Promise(r => setTimeout(r, 10));
    }
    expect(isRotating()).toBe(true);

    const addHandler = ipcHandlers.get('ssh:add');
    expect(addHandler).toBeDefined();

    let addDone = false;
    const addPromise = addHandler!(
      {},
      {
        id: 'ssh2',
        name: 'ssh2',
        host: 'localhost',
        port: 22,
        user: 'root',
        auth: { method: 'password', password: 'new-pass' }
      }
    ).then(() => {
      addDone = true;
    });

    await new Promise(r => setTimeout(r, 20));
    expect(addDone).toBe(false);

    gateResolve();
    await rotationPromise;
    await addPromise;

    expect(addDone).toBe(true);

    const ssh2Row = localDb()
      .prepare('SELECT encryptedPayload FROM connections WHERE id = ?')
      .get('ssh2') as { encryptedPayload: string };
    expect(ssh2Row).toBeDefined();
    const ssh2Payload = JSON.parse(ssh2Row.encryptedPayload);

    const { decryptPayload } = await import('@host/main/testing/crypto');
    expect(() => decryptPayload(ssh2Payload, NEW_KEY)).not.toThrow();
    expect(() => decryptPayload(ssh2Payload, OLD_KEY)).toThrow();
  });

  it('ssh:add validates configuration before waiting for rotation', async () => {
    let gateResolve!: () => void;
    const gate = new Promise<void>(res => {
      gateResolve = res;
    });
    vi.spyOn(secretKeyService, 'setSecretKey').mockImplementationOnce(async () => {
      await gate;
    });

    const { changeSecretKey } = await import('@electron/services/MasterKeyService');
    const rotation = changeSecretKey('some-new-key', 'user-1');
    await new Promise(r => setTimeout(r, 10));

    const addHandler = ipcHandlers.get('ssh:add');
    const res = await addHandler!({}, { id: 'ssh-bad', name: '', host: '' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/give the host a name/i);

    gateResolve();
    await rotation.catch(() => {});
  });

  it('ssh:remove waits for rotation before removing host', async () => {
    await secretKeyService.setSecretKey(OLD_KEY);

    const payload = (await import('@host/main/testing/crypto')).encryptPayload(
      JSON.stringify({ host: 'ssh-del.example.com', auth: { method: 'password', password: 'p' } }),
      OLD_KEY
    );
    localDb()
      .prepare(
        'INSERT INTO connections (id, userId, name, dialect, encryptedPayload, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?)'
      )
      .run('ssh-del', USER, 'ssh-del', 'ssh', JSON.stringify(payload), 'now', 'now');

    let gateResolve!: () => void;
    const gate = new Promise<void>(res => {
      gateResolve = res;
    });
    const origSet = secretKeyService.setSecretKey.bind(secretKeyService);
    vi.spyOn(secretKeyService, 'setSecretKey').mockImplementationOnce(async key => {
      await gate;
      return origSet(key);
    });

    const { changeSecretKey } = await import('@electron/services/MasterKeyService');
    const rotation = changeSecretKey(NEW_KEY, USER);
    await new Promise(r => setTimeout(r, 10));

    const removeHandler = ipcHandlers.get('ssh:remove');
    let removeDone = false;
    const removePromise = removeHandler!({}, { id: 'ssh-del' }).then(() => {
      removeDone = true;
    });

    await new Promise(r => setTimeout(r, 20));
    expect(removeDone).toBe(false);

    gateResolve();
    await rotation;
    await removePromise;
    expect(removeDone).toBe(true);

    const row = localDb()
      .prepare('SELECT isDeleted FROM connections WHERE id = ?')
      .get('ssh-del') as { isDeleted: number };
    expect(row.isDeleted).toBe(1);
  });

  it('ssh:update waits for rotation and seals under the NEW key', async () => {
    await secretKeyService.setSecretKey(OLD_KEY);
    const { encryptPayload, decryptPayload } = await import('@host/main/testing/crypto');
    const payload = encryptPayload(
      JSON.stringify({ host: 'ssh-upd.example.com', auth: { method: 'password', password: 'p' } }),
      OLD_KEY
    );
    localDb()
      .prepare(
        'INSERT INTO connections (id, userId, name, dialect, encryptedPayload, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?)'
      )
      .run('ssh-upd', USER, 'ssh-upd', 'ssh', JSON.stringify(payload), 'now', 'now');

    let gateResolve!: () => void;
    const gate = new Promise<void>(res => {
      gateResolve = res;
    });
    const origSet = secretKeyService.setSecretKey.bind(secretKeyService);
    vi.spyOn(secretKeyService, 'setSecretKey').mockImplementationOnce(async key => {
      await gate;
      return origSet(key);
    });

    const { changeSecretKey } = await import('@electron/services/MasterKeyService');
    const rotation = changeSecretKey(NEW_KEY, USER);
    await new Promise(r => setTimeout(r, 10));

    let updateDone = false;
    const updatePromise = ipcHandlers.get('ssh:update')!(
      {},
      {
        id: 'ssh-upd',
        name: 'renamed',
        host: 'ssh-upd2.example.com',
        port: 22,
        user: 'root',
        auth: { method: 'password', password: 'p' }
      }
    ).then(() => {
      updateDone = true;
    });

    await new Promise(r => setTimeout(r, 20));
    expect(updateDone).toBe(false);

    gateResolve();
    await rotation;
    await updatePromise;
    expect(updateDone).toBe(true);

    const row = localDb()
      .prepare('SELECT encryptedPayload FROM connections WHERE id = ?')
      .get('ssh-upd') as { encryptedPayload: string };
    const sealed = JSON.parse(row.encryptedPayload);
    expect(() => decryptPayload(sealed, NEW_KEY)).not.toThrow();
    expect(() => decryptPayload(sealed, OLD_KEY)).toThrow();
  });
});
