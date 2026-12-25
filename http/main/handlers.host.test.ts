import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { HttpEnvironmentChange, HttpEnvironmentSummary } from '../shared/environmentSummary';

interface IpcEnvelope {
  success: boolean;
  data?: unknown;
  error?: string;
}
const ipcHandlers = new Map<string, (event: unknown, req?: unknown) => Promise<IpcEnvelope>>();
vi.mock('electron', () => ({
  app: { on: vi.fn(), getPath: () => '/tmp', getVersion: () => '9.9.9', isPackaged: false },
  dialog: {},
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, req?: unknown) => Promise<IpcEnvelope>) =>
      ipcHandlers.set(channel, fn)
  }
}));

const { keychain, dbRef, syncMock, ownerMock } = vi.hoisted(() => ({
  keychain: new Map<string, string>(),
  dbRef: { db: null as Database.Database | null },
  syncMock: { triggerSync: vi.fn(), waitForSyncIdle: vi.fn(async () => {}) },
  ownerMock: { getOwnerId: vi.fn((): string => 'user-1') }
}));
vi.mock('@electron/services/secureStore', () => ({
  secureStore: {
    get: (name: string) => keychain.get(name) ?? null,
    set: (name: string, value: string) => void keychain.set(name, value),
    delete: (name: string) => keychain.delete(name)
  }
}));
vi.mock('@electron/utils/LocalDatabase', () => ({ getLocalDb: () => dbRef.db }));
vi.mock('@electron/services/LocalOwnerService', () => ({ localOwner: ownerMock }));
vi.mock('@electron/services/SyncService', () => ({ syncService: syncMock }));

import { createExtensionIpc } from '@host/main/ipc';
import { secretKeyService } from '@host/main/sealedConnections';
import {
  EXTENSION_CONNECTION_KINDS_SQL,
  EXTENSION_TABLES_SQL,
  recordExtensionConnectionKinds
} from '@host/main/testing/extensionTables';
import { decryptPayload, encryptPayload } from '@host/main/testing/crypto';
import { manifest } from '../manifest';
import { registerHttpHandlers } from './handlers';

const engineMock = {
  call: vi.fn(),
  cancel: vi.fn(),
  discard: vi.fn(),
  forgetCookies: vi.fn(),
  close: vi.fn()
};
const KEY = 'a-long-master-key';
const SECRET = 'sk-live-4242';

function localDb(): Database.Database {
  if (!dbRef.db) throw new Error('the test database is not open');
  return dbRef.db;
}

function openDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE connections (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT NOT NULL, dialect TEXT NOT NULL,
      encryptedPayload TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      isDirty INTEGER DEFAULT 0, isDeleted INTEGER DEFAULT 0, isLocalOnly INTEGER DEFAULT 0);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE project_connections (projectId TEXT NOT NULL, connectionId TEXT NOT NULL);
    CREATE TABLE tab_sessions (connectionId TEXT NOT NULL, userId TEXT NOT NULL);
    CREATE TABLE connection_secrets (connectionId TEXT NOT NULL, name TEXT NOT NULL, sealedPayload TEXT NOT NULL,
      updatedAt TEXT NOT NULL, PRIMARY KEY (connectionId, name));
    CREATE TABLE ai_audit (userId TEXT NOT NULL, connectionId TEXT NOT NULL);
    CREATE TABLE ai_action_approvals (connectionId TEXT NOT NULL, userId TEXT NOT NULL);
    INSERT INTO projects VALUES ('p1', 'Shop'), ('p2', 'Blog');
  `);
  // What a master-key reset clears besides.
  for (const table of [
    'query_history',
    'erd_cache',
    'erd_node_positions',
    'schema_index',
    'schema_index_runs'
  ]) {
    db.exec(`CREATE TABLE ${table} (connectionId TEXT)`);
  }
  db.exec(`
    CREATE TABLE backup_jobs (id TEXT, sourceConnectionId TEXT, targetConnectionId TEXT);
    CREATE TABLE backup_runs (jobId TEXT);
    CREATE TABLE column_widths (tableKey TEXT);
    CREATE TABLE temp_outputs (id TEXT);
  `);
  db.exec(EXTENSION_TABLES_SQL);
  db.exec(EXTENSION_CONNECTION_KINDS_SQL);
  recordExtensionConnectionKinds(
    db,
    (manifest.connectionKinds ?? []).map(kind => ({ extensionId: manifest.id, kind }))
  );
  return db;
}

async function call(channel: string, req?: unknown): Promise<unknown> {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  const reply = await handler({}, req);
  if (!reply.success) throw new Error(reply.error);
  return reply.data;
}
const list = () => call('http:env-list') as Promise<HttpEnvironmentSummary[]>;
const save = (change: HttpEnvironmentChange) =>
  call('http:env-save', change) as Promise<{ id: string }>;

const change = (overrides: Partial<HttpEnvironmentChange> = {}): HttpEnvironmentChange => ({
  name: 'Staging',
  environment: 'staging',
  baseUrl: 'https://api.example.com/v1',
  variables: [{ id: 'v1', name: 'tenant', value: 'acme' }],
  allowedOrigins: ['https://auth.example.com/login'],
  secrets: [{ id: 's1', name: 'apiToken', value: SECRET }],
  removedSecretIds: [],
  ...overrides
});

interface StoredRow {
  name: string;
  encryptedPayload: string;
  isDirty: number;
  isDeleted: number;
  isLocalOnly: number;
}
const storedRow = (id: string) =>
  localDb().prepare<[string], StoredRow>('SELECT * FROM connections WHERE id = ?').get(id);
function sealedFields(id: string): Record<string, unknown> {
  const row = storedRow(id);
  if (!row) throw new Error(`no row ${id}`);
  return JSON.parse(decryptPayload(JSON.parse(row.encryptedPayload), KEY)) as Record<
    string,
    unknown
  >;
}
function seed(id: string, fields: object, { key = KEY, userId = 'user-1', dialect = 'http' } = {}) {
  localDb()
    .prepare(
      `INSERT INTO connections (id, userId, name, dialect, encryptedPayload, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'now', 'now')`
    )
    .run(id, userId, id, dialect, JSON.stringify(encryptPayload(JSON.stringify(fields), key)));
}

beforeEach(async () => {
  ipcHandlers.clear();
  keychain.clear();
  syncMock.triggerSync.mockClear();
  dbRef.db = openDb();
  registerHttpHandlers(createExtensionIpc(manifest), engineMock);
  await secretKeyService.setSecretKey(KEY);
});

describe('http environments', () => {
  it('saves one and lists it without its secret values', async () => {
    const { id } = await save(change({ color: 'violet', projects: [{ id: 'p1', name: 'Shop' }] }));
    const environments = await list();
    expect(environments).toEqual([
      {
        id,
        name: 'Staging',
        environment: 'staging',
        color: 'violet',
        projects: [{ id: 'p1', name: 'Shop' }],
        baseUrl: 'https://api.example.com/v1',
        variables: [{ id: 'v1', name: 'tenant', value: 'acme' }],
        secrets: [{ id: 's1', name: 'apiToken' }],
        allowedOrigins: ['https://auth.example.com']
      }
    ]);
    expect(JSON.stringify(environments)).not.toContain(SECRET);
    expect(storedRow(id)?.encryptedPayload).not.toContain(SECRET);
    expect(sealedFields(id).secrets).toEqual([{ id: 's1', name: 'apiToken', value: SECRET }]);
    expect(syncMock.triggerSync).toHaveBeenCalled();
  });

  it('keeps a secret whose value was not sent, and what this form does not show', async () => {
    seed('e1', {
      baseUrl: 'https://old.example.com',
      secrets: [{ id: 's1', name: 'apiToken', value: SECRET }],
      network: { proxy: { kind: 'manual', url: 'http://proxy:8080', password: 'pw' } },
      auth: { kind: 'passkey', with: 'a newer version' },
      addedLater: { by: 'a newer version' }
    });
    await save(change({ id: 'e1', secrets: [{ id: 's1', name: 'token' }] }));
    expect(sealedFields('e1')).toMatchObject({
      baseUrl: 'https://api.example.com/v1',
      secrets: [{ id: 's1', name: 'token', value: SECRET }],
      network: { proxy: { kind: 'manual', url: 'http://proxy:8080', password: 'pw' } },
      auth: { kind: 'passkey', with: 'a newer version' },
      addedLater: { by: 'a newer version' }
    });
    const listed = JSON.stringify(await list());
    expect(listed).not.toContain('proxy');
    expect(listed).not.toContain('addedLater');
  });

  it('does not lose either of two changes made at once', async () => {
    const { id } = await save(change());
    await Promise.all([
      save(change({ id, secrets: [{ id: 's2', name: 'second', value: 'two' }] })),
      save(change({ id, secrets: [{ id: 's3', name: 'third', value: 'three' }] }))
    ]);
    const [environment] = await list();
    expect(environment.secrets.map(({ name }) => name)).toEqual(['apiToken', 'second', 'third']);
  });

  it.each([
    ['a name', { name: ' ' }],
    ['a value for a new secret', { secrets: [{ id: 's1', name: 'apiToken' }] }],
    ['a base URL with a scheme', { baseUrl: 'api.example.com' }]
  ])('asks for %s', async (_what, overrides) => {
    await expect(save(change(overrides))).rejects.toThrow();
    expect(await list()).toEqual([]);
  });

  it('keeps an address on this computer on this device, and syncs it once it has moved', async () => {
    const { id } = await save(change({ baseUrl: 'http://localhost:3000' }));
    expect(storedRow(id)).toMatchObject({ isLocalOnly: 1, isDirty: 0 });
    await save(change({ id, secrets: [] }));
    expect(storedRow(id)).toMatchObject({ isLocalOnly: 0, isDirty: 1 });
  });

  it('refuses an id that names nothing, and trims names', async () => {
    await expect(save(change({ id: '' }))).rejects.toThrow('no longer exists');
    const { id } = await save(
      change({
        baseUrl: ' https://{{host}}/ ',
        variables: [{ id: 'v1', name: ' host ', value: 'a.example' }]
      })
    );
    expect(sealedFields(id)).toMatchObject({
      baseUrl: 'https://{{host}}/',
      variables: [{ name: 'host' }]
    });
  });

  it('changes the workspaces and nothing else', async () => {
    const { id } = await save(change());
    const before = sealedFields(id);
    await call('http:env-set-projects', { id, projects: [{ id: 'p2', name: 'Blog' }] });
    expect(sealedFields(id)).toEqual(before);
    expect((await list())[0].projects).toEqual([{ id: 'p2', name: 'Blog' }]);
  });

  it('deletes one with its device-only secrets, leaving a tombstone for sync', async () => {
    const { id } = await save(change());
    localDb().prepare("INSERT INTO connection_secrets VALUES (?, 'oauth', '{}', 'now')").run(id);
    await call('http:env-delete', { id });
    expect(await list()).toEqual([]);
    expect(storedRow(id)).toMatchObject({ isDeleted: 1, isDirty: 1 });
    expect(localDb().prepare('SELECT * FROM connection_secrets').all()).toEqual([]);
  });

  it('touches no database connection and no other account', async () => {
    seed('db1', { host: 'db.example.com' }, { dialect: 'postgresql' });
    seed('theirs', {}, { userId: 'user-2' });
    for (const id of ['db1', 'theirs']) {
      await expect(save(change({ id }))).rejects.toThrow('no longer exists');
      await expect(call('http:env-delete', { id })).rejects.toThrow('no longer exists');
      expect(storedRow(id)).toMatchObject({ name: id, isDeleted: 0 });
    }
    expect(await list()).toEqual([]);
  });

  it('lists one it cannot open or read, and refuses to save over it', async () => {
    seed('fine', { baseUrl: 'https://a.example.com' });
    seed('sealed', {}, { key: 'some-other-long-key' });
    seed('newer', { network: { proxy: { kind: 'from-a-newer-version' } } });
    const problems = Object.fromEntries((await list()).map(({ id, problem }) => [id, problem]));
    expect(problems).toEqual({ fine: undefined, sealed: 'locked', newer: 'unreadable' });
    await expect(save(change({ id: 'sealed' }))).rejects.toThrow('cannot open');
    await expect(save(change({ id: 'newer' }))).rejects.toThrow('cannot read');
  });
});

describe('sending with an environment', () => {
  it('gives the engine the secrets, and remembers an origin the user agreed to', async () => {
    const { id } = await save(change());
    const ask = { origin: 'https://other.example', secrets: ['apiToken'], canRemember: true };
    engineMock.call.mockResolvedValueOnce({ kind: 'ask', ask });
    engineMock.call.mockResolvedValueOnce({ kind: 'cancelled' });
    const request = {
      method: 'GET',
      url: 'https://other.example/{{tenant}}?k={{apiToken}}',
      params: [],
      headers: []
    };
    await call('http:send', { sendId: 'a', environmentId: id, request, collectionVariables: [] });
    expect(engineMock.call.mock.lastCall?.[1]).toMatchObject({
      request: {
        request: { url: { text: `https://other.example/acme?k=${SECRET}` } },
        allowedOrigins: ['https://api.example.com', 'https://auth.example.com'],
        secrets: [{ name: 'apiToken', value: SECRET }],
        userAgent: 'Darang/9.9.9'
      }
    });
    await call('http:answer', { sendId: 'a', isAllowed: true, shouldRemember: true });
    expect((await list())[0].allowedOrigins).toEqual([
      'https://auth.example.com',
      'https://other.example'
    ]);
    expect(sealedFields(id).secrets).toEqual([{ id: 's1', name: 'apiToken', value: SECRET }]);
  });
});

describe('http environments and the master key', () => {
  const NEW_KEY = 'another-long-master-key';

  it('opens with the new key after a change', async () => {
    const { changeSecretKey } = await import('@electron/services/MasterKeyService');
    const { id } = await save(change());
    await changeSecretKey(NEW_KEY, 'user-1');
    expect(await list()).toMatchObject([{ id, secrets: [{ name: 'apiToken' }] }]);
    expect((await list())[0].problem).toBeUndefined();
  });

  it('is gone after a reset', async () => {
    const { resetSecretKey } = await import('@electron/services/MasterKeyService');
    await save(change());
    await resetSecretKey(NEW_KEY, 'user-1');
    expect(await list()).toEqual([]);
  });
});
