import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { HttpEnvironmentChange, HttpEnvironmentSummary } from '../shared/environmentSummary';
import type { HttpHistoryEntry, HttpHistoryRow } from '../shared/history.types';

interface IpcEnvelope {
  success: boolean;
  data?: unknown;
  error?: string;
}
const { dialogMock, openPageMock, saveDialogMock } = vi.hoisted(() => ({
  saveDialogMock: vi.fn(async (_options: object): Promise<object> => ({ canceled: true })),
  openPageMock: vi.fn(async (_url: string) => {}),
  dialogMock: vi.fn(async (): Promise<{ filePaths: string[] }> => ({ filePaths: [] }))
}));
const ipcHandlers = new Map<string, (event: unknown, req?: unknown) => Promise<IpcEnvelope>>();
vi.mock('electron', () => ({
  app: { on: vi.fn(), getPath: () => '/tmp', getVersion: () => '9.9.9', isPackaged: false },
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: dialogMock, showSaveDialog: saveDialogMock },
  shell: { openExternal: openPageMock },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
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
vi.mock('@electron/services/SyncService', () => ({
  syncService: syncMock,
  currentSyncProblem: () => undefined,
  onSyncCycleEnd: vi.fn()
}));

import { createExtensionIpc } from '@host/main/ipc';
import { secretKeyService } from '@host/main/sealedConnections';
import {
  EXTENSION_CONNECTION_KINDS_SQL,
  EXTENSION_TABLES_SQL,
  recordExtensionConnectionKinds,
  recordExtensionTables
} from '@host/main/testing/extensionTables';
import { decryptPayload, encryptPayload } from '@host/main/testing/crypto';
import { DEFAULT_NETWORK } from '../shared/environment';
import { networkFormOf } from '../shared/networkForm';
import { manifest } from '../manifest';
import { LiveSends } from './liveSends';
import { registerHttpHandlers } from './handlers';

const engineMock = {
  call: vi.fn(),
  cancel: vi.fn(),
  discard: vi.fn(),
  stopLive: vi.fn(),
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
  const tables = manifest.localTables ?? [];
  for (const { ddl } of tables) db.exec(ddl);
  recordExtensionTables(
    db,
    tables.map(table => ({ extensionId: manifest.id, table }))
  );
  recordExtensionConnectionKinds(
    db,
    (manifest.connectionKinds ?? []).map(kind => ({ extensionId: manifest.id, kind }))
  );
  return db;
}

const sender = new EventEmitter();

async function call(channel: string, req?: unknown): Promise<unknown> {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  const reply = await handler({ sender }, req);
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
  asksBeforeChanges: true,
  network: networkFormOf(DEFAULT_NETWORK),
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

let handlers: ReturnType<typeof registerHttpHandlers>;
beforeEach(async () => {
  ipcHandlers.clear();
  keychain.clear();
  syncMock.triggerSync.mockClear();
  dbRef.db = openDb();
  handlers = registerHttpHandlers(
    createExtensionIpc(manifest),
    engineMock,
    new LiveSends(() => {}),
    () => expect.fail('no script runs here')
  );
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
        allowedOrigins: ['https://auth.example.com'],
        asksBeforeChanges: true,
        network: networkFormOf(DEFAULT_NETWORK),
        unpickedFiles: []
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
      network: {
        proxy: { kind: 'manual', url: 'http://proxy:8080', password: 'proxy-pass' },
        addedLater: true
      },
      auth: { kind: 'passkey', with: 'a newer version' },
      addedLater: { by: 'a newer version' }
    });
    const [{ network }] = await list();
    await save(change({ id: 'e1', secrets: [{ id: 's1', name: 'token' }], network }));
    expect(sealedFields('e1')).toMatchObject({
      baseUrl: 'https://api.example.com/v1',
      secrets: [{ id: 's1', name: 'token', value: SECRET }],
      network: {
        proxy: { kind: 'manual', url: 'http://proxy:8080', password: 'proxy-pass' },
        addedLater: true
      },
      auth: { kind: 'passkey', with: 'a newer version' },
      addedLater: { by: 'a newer version' }
    });
    const listed = JSON.stringify(await list());
    expect(listed).not.toContain('proxy-pass');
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

  it('keeps a sign-in whose credential is a secret, and refuses any other', async () => {
    const auth = { kind: 'bearer' as const, token: '{{apiToken}}' };
    const { id } = await save(change({ auth, asksBeforeChanges: false }));
    expect((await list())[0]).toMatchObject({ auth, asksBeforeChanges: false });
    await expect(save(change({ id, auth: { ...auth, token: 'typed-out' } }))).rejects.toThrow(
      'as a secret'
    );
    await save(change({ id }));
    expect(sealedFields(id)).toMatchObject({ auth, asksBeforeChanges: true });
    await save(change({ id, auth: { kind: 'none' } }));
    expect((await list())[0].auth).toBeUndefined();
  });

  it('shows the window no credential of a stored sign-in, and only that there is an unknown one', async () => {
    seed('e1', { auth: { kind: 'basic', username: 'me', password: 'typed-out' } });
    seed('e2', { auth: { kind: 'passkey', with: 'a newer version' } });
    const environments = await list();
    const authOf = (id: string) => environments.find(environment => environment.id === id)?.auth;
    expect(authOf('e1')).toEqual({ kind: 'basic', username: 'me', password: '' });
    expect(authOf('e2')).toEqual({ kind: 'unsupported', original: {} });
    await save(change({ id: 'e2', secrets: [], auth: authOf('e2') }));
    expect(sealedFields('e2').auth).toEqual({ kind: 'passkey', with: 'a newer version' });
  });

  it('adds secrets under free names, and never over what is there', async () => {
    const { id } = await save(change());
    const names = await call('http:env-add-secrets', {
      environmentId: id,
      reservedNames: ['userId'],
      secrets: [
        { name: 'apiToken', value: 'new-1' },
        { name: 'tenant', value: 'new-2' },
        { name: 'userId', value: 'new-3' },
        { name: 'baseUrl', value: 'new-4' },
        { name: 'password', value: 'new-5' }
      ]
    });
    expect(names).toEqual(['apiToken_2', 'tenant_2', 'userId_2', 'baseUrl_2', 'password']);
    expect(sealedFields(id).secrets).toMatchObject([
      { name: 'apiToken', value: SECRET },
      { name: 'apiToken_2', value: 'new-1' },
      { name: 'tenant_2', value: 'new-2' },
      { name: 'userId_2', value: 'new-3' },
      { name: 'baseUrl_2', value: 'new-4' },
      { name: 'password', value: 'new-5' }
    ]);
    expect(JSON.stringify(await list())).not.toContain('new-');
    const empty = { environmentId: id, reservedNames: [], secrets: [{ name: 'x', value: '' }] };
    await expect(call('http:env-add-secrets', empty)).rejects.toThrow('Enter a value');
  });

  it.each([
    ['a name', { name: ' ' }],
    ['a value for a new secret', { secrets: [{ id: 's1', name: 'apiToken' }] }],
    ['a base URL of the web', { baseUrl: 'ftp://api.example.com' }]
  ])('asks for %s', async (_what, overrides) => {
    await expect(save(change(overrides))).rejects.toThrow();
    expect(await list()).toEqual([]);
  });

  it.each(['http://localhost:3000', 'localhost:3000'])(
    'keeps %s on this device, and syncs it once it has moved',
    async baseUrl => {
      const { id } = await save(change({ baseUrl }));
      expect(storedRow(id)).toMatchObject({ isLocalOnly: 1, isDirty: 0 });
      await save(change({ id, secrets: [] }));
      expect(storedRow(id)).toMatchObject({ isLocalOnly: 0, isDirty: 1 });
    }
  );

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

describe('a sign-in', () => {
  const target = (environmentId: string) => ({
    environmentId,
    collectionVariables: [],
    auth: {
      kind: 'oauth2',
      grant: 'authorization-code',
      authorizationUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'app',
      clientSecret: '{{apiToken}}',
      scope: ''
    }
  });
  const tokenRow = () =>
    localDb()
      .prepare<[], { sealedPayload: string }>('SELECT sealedPayload FROM connection_secrets')
      .get();
  const signIn = (environmentId: string) => {
    openPageMock.mockImplementationOnce(async page => {
      const { searchParams } = new URL(page);
      const back = `${searchParams.get('redirect_uri')}?code=c&state=${searchParams.get('state')}`;
      expect((await fetch(back)).status).toBe(200);
    });
    engineMock.call.mockResolvedValueOnce({ kind: 'reply', reply: { replyId: 't', status: 200 } });
    const reply = { access_token: 'the-token', refresh_token: 'the-refresh-token' };
    engineMock.call.mockResolvedValueOnce(Buffer.from(JSON.stringify(reply)));
    return call('http:oauth-start', { signInId: 'o', ...target(environmentId) });
  };

  it('keeps its token sealed on this device, and gives the window its state only', async () => {
    const { id } = await save(change());
    syncMock.triggerSync.mockClear();
    const isDirty = storedRow(id)?.isDirty;
    const status = { isSignedIn: true, renewsItself: true };
    expect(await signIn(id)).toEqual({ kind: 'signed-in', status });
    expect(await call('http:oauth-status', target(id))).toEqual(status);
    expect(engineMock.discard).toHaveBeenCalledWith(['t']);
    const sealed = tokenRow()?.sealedPayload ?? '';
    expect(sealed).not.toContain('the-');
    expect(decryptPayload(JSON.parse(sealed), KEY)).toContain('the-refresh-token');
    // A token is never synced, and does not make its environment sync.
    expect(JSON.stringify(sealedFields(id))).not.toContain('the-token');
    expect(storedRow(id)?.isDirty).toBe(isDirty);
    expect(syncMock.triggerSync).not.toHaveBeenCalled();

    await call('http:oauth-clear', target(id));
    expect(tokenRow()).toBeUndefined();
    expect(await call('http:oauth-status', target(id))).toMatchObject({ isSignedIn: false });
  });

  it('is gone with its environment', async () => {
    const { id } = await save(change());
    await signIn(id);
    expect(tokenRow()).toBeDefined();
    await call('http:env-delete', { id });
    expect(tokenRow()).toBeUndefined();
  });

  it('ends when everything is closed', async () => {
    const { id } = await save(change());
    openPageMock.mockResolvedValueOnce(undefined);
    openPageMock.mockClear();
    const outcome = call('http:oauth-start', { signInId: 'o', ...target(id) });
    await vi.waitFor(() => expect(openPageMock).toHaveBeenCalled());
    handlers.cancelAll();
    expect(await outcome).toEqual({ kind: 'cancelled' });
  });
});

it('cancels what a window sent when it is loaded anew', async () => {
  const outcome = Promise.withResolvers<object>();
  engineMock.call.mockClear().mockReturnValueOnce(outcome.promise);
  engineMock.cancel.mockImplementationOnce(() => outcome.resolve({ kind: 'cancelled' }));
  const request = { method: 'GET', url: 'https://api.example.com', params: [], headers: [] };
  const sending = call('http:send', { sendId: 'open', request, collectionVariables: [] });
  await vi.waitFor(() => expect(engineMock.call).toHaveBeenCalled());
  sender.emit('did-navigate');
  expect(await sending).toEqual({ kind: 'cancelled' });
});

describe('files', () => {
  const pick = (path: string | undefined, requestId?: string) => {
    dialogMock.mockResolvedValueOnce({ filePaths: path === undefined ? [] : [path] });
    return call('http:pick-file', { requestId });
  };
  const send = (fields: object) =>
    call('http:send', {
      sendId: 'f',
      collectionVariables: [],
      ...fields,
      request: {
        method: 'POST',
        url: 'https://api.example.com',
        params: [],
        headers: [],
        ...('body' in fields && { body: fields.body })
      }
    });
  const withCa = (caFile: string) =>
    change({ network: { ...networkFormOf(DEFAULT_NETWORK), caFile } });

  it('go with a request only after the user picked them for it', async () => {
    engineMock.call.mockClear();
    const body = { kind: 'file', path: '/home/me/a.txt' };
    expect(await pick(undefined, 'r1')).toBeUndefined();
    const refused = {
      kind: 'problems',
      problems: [{ kind: 'file-not-picked', path: '/home/me/a.txt', place: 'body' }]
    };
    expect(await send({ requestId: 'r1', body })).toEqual(refused);
    expect(await pick('/home/me/a.txt', 'r1')).toBe('/home/me/a.txt');
    expect(await send({ requestId: 'r2', body })).toEqual(refused);
    expect(engineMock.call).not.toHaveBeenCalled();
    engineMock.call.mockResolvedValueOnce({ kind: 'cancelled' });
    expect(await send({ requestId: 'r1', body })).toEqual({ kind: 'cancelled' });
  });

  it('of an environment work when picked here, and not when its path was only sent or synced', async () => {
    engineMock.call.mockClear();
    const { id } = await save(withCa('/etc/made-up.pem'));
    const refused = {
      kind: 'problems',
      problems: [{ kind: 'file-not-picked', path: '/etc/made-up.pem', place: 'environment' }]
    };
    expect((await list())[0].unpickedFiles).toEqual(['/etc/made-up.pem']);
    expect(await send({ environmentId: id })).toEqual(refused);
    expect(await call('http:env-test', withCa('/etc/made-up.pem'))).toMatchObject({
      success: false,
      error: expect.stringContaining('"made-up.pem"')
    });
    expect(engineMock.call).not.toHaveBeenCalled();

    await pick('/home/me/ca.pem');
    await save({ ...withCa('/home/me/ca.pem'), id });
    expect((await list())[0]).toMatchObject({
      network: { caFile: '/home/me/ca.pem' },
      unpickedFiles: []
    });
    engineMock.call.mockResolvedValueOnce({ kind: 'cancelled' });
    expect(await send({ environmentId: id })).toEqual({ kind: 'cancelled' });
    // What an environment connects with is not for a body, and not for the next environment.
    const body = { kind: 'file', path: '/home/me/ca.pem' };
    expect(await send({ requestId: id, body })).toMatchObject({ kind: 'problems' });
    const other = await save(withCa('/home/me/ca.pem'));
    expect(await send({ environmentId: other.id })).toMatchObject({ kind: 'problems' });

    // Taken out, and brought back by a sync: it is asked for again.
    await save({ ...change(), id });
    await save({ ...withCa('/home/me/ca.pem'), id });
    expect((await list())[0].unpickedFiles).toEqual(['/home/me/ca.pem']);

    await pick('/home/me/ca.pem');
    await save({ ...withCa('/home/me/ca.pem'), id });
    await call('http:env-delete', { id });
    expect(localDb().prepare('SELECT * FROM http_file_grants WHERE ownerId = ?').all(id)).toEqual(
      []
    );
  });
});

describe('the history', () => {
  const template = (fields: object = {}) => ({
    method: 'POST',
    url: '{{baseUrl}}/users?token=typed-in',
    params: [{ id: 'p', name: 'page', value: '{{page}}' }],
    headers: [{ id: 'h', name: 'Authorization', value: 'Bearer {{apiToken}}' }],
    ...fields
  });
  const hop = (fields: object = {}) => ({
    method: 'POST',
    url: 'https://api.example.com/v1/users?token=typed-in&page=2',
    headers: [],
    droppedHeaders: [],
    timings: { total: 12.4 },
    ...fields
  });
  const reply = (hops = [hop()]) => ({
    kind: 'reply',
    reply: { replyId: 'x', status: 201, hops, body: { size: 5 } }
  });
  let sends = 0;
  async function send(outcome: object, fields: object = {}): Promise<void> {
    engineMock.call.mockResolvedValueOnce(outcome);
    await call('http:send', {
      sendId: `h${sends++}`,
      collectionId: 'c1',
      requestId: 'r1',
      name: 'Add user',
      request: template(),
      collectionVariables: [{ id: 'v', name: 'page', value: '2' }],
      ...fields
    });
  }
  const without = { request: template({ url: 'https://a.test/x', headers: [] }) };
  const history = (filter: object = {}) =>
    call('http:history-list', filter) as Promise<HttpHistoryRow[]>;

  it('keeps the template and the last address, without credentials', async () => {
    const { id: environmentId } = await save(change());
    const last = hop({ method: 'GET', url: 'https://api.example.com/v1/done?token=typed-in' });
    await send(reply([hop(), last]), { environmentId });
    const [row, ...others] = await history();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      environmentId,
      collectionId: 'c1',
      requestId: 'r1',
      name: 'Add user',
      method: 'POST',
      url: 'https://api.example.com/v1/done?token=••••',
      status: 201,
      durationMs: 25,
      size: 5
    });
    const entry = (await call('http:history-get', { id: row.id })) as HttpHistoryEntry;
    expect(entry.template).toEqual(template({ url: '{{baseUrl}}/users?token=••••' }));
    const stored = JSON.stringify(localDb().prepare('SELECT * FROM http_history').all());
    expect(stored).not.toContain('typed-in');
    expect(stored).not.toContain(SECRET);
  });

  it('keeps what got no reply, and not what was never sent', async () => {
    await send({ kind: 'failed', message: 'Nothing accepts connections.', hops: [hop()] }, without);
    await send({ kind: 'failed', message: 'Stopped.', hops: [] }, without);
    await send({ kind: 'cancelled' }, without);
    await send(reply(), { request: template({ url: '{{nowhere}}' }) });
    engineMock.call.mockReset();
    const rows = await history();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBeUndefined();
  });

  it('is searched, and cleared for one collection or whole', async () => {
    await send(reply([hop({ url: 'https://a.test/100%_done' })]), { ...without, name: 'First' });
    await send(reply([hop({ url: 'https://a.test/other' })]), { ...without, collectionId: 'c2' });
    const names = async (filter: object) => (await history(filter)).map(({ url }) => url);
    expect(await names({ search: '100%_' })).toEqual(['https://a.test/100%_done']);
    expect(await names({ search: 'post FIRST' })).toEqual(['https://a.test/100%_done']);
    expect(await names({ search: '_ther' })).toEqual([]);
    expect(await names({ collectionId: 'c2' })).toEqual(['https://a.test/other']);
    await call('http:history-clear', { collectionId: 'c2' });
    expect(await names({})).toEqual(['https://a.test/100%_done']);
    await call('http:history-clear', {});
    expect(await names({})).toEqual([]);
  });

  it('keeps the last 1 000 of each account', async () => {
    const insert = localDb().prepare(
      `INSERT INTO http_history (id, userId, sentAt, name, template, isBodyLeftOut, method, url, durationMs)
       VALUES (?, ?, ?, 'old', '{}', 0, 'GET', '', 1)`
    );
    for (let i = 0; i < 1000; i++) insert.run(`mine-${i}`, 'user-1', i);
    insert.run('theirs', 'user-2', 0);
    await send(reply(), without);
    const rows = await history();
    expect(rows).toHaveLength(1000);
    expect(rows[0].name).toBe('Add user');
    expect(rows.at(-1)?.id).toBe('mine-1');

    ownerMock.getOwnerId.mockReturnValue('user-2');
    try {
      expect(await history()).toMatchObject([{ id: 'theirs' }]);
      expect(await call('http:history-get', { id: 'mine-5' })).toBeUndefined();
      await call('http:history-clear', {});
    } finally {
      ownerMock.getOwnerId.mockReturnValue('user-1');
    }
    expect(await history()).toHaveLength(1000);
  });

  it('goes with its environment, also when that is deleted while a request runs', async () => {
    const { id: environmentId } = await save(change());
    await send(reply(), { environmentId });
    await send(reply(), without);
    await call('http:env-delete', { id: environmentId });
    expect(await history()).toHaveLength(1);

    const other = await save(change());
    const ended = Promise.withResolvers<object>();
    engineMock.call.mockReturnValueOnce(ended.promise);
    const sending = call('http:send', {
      sendId: 'late',
      environmentId: other.id,
      request: template(),
      collectionVariables: [{ id: 'v', name: 'page', value: '2' }]
    });
    await vi.waitFor(() => expect(engineMock.call).toHaveBeenCalledWith('send', expect.anything()));
    await call('http:env-delete', { id: other.id });
    ended.resolve(reply());
    await sending;
    expect(await history()).toHaveLength(1);
  });

  it('never fails a send', async () => {
    localDb().exec('DROP TABLE http_history');
    engineMock.call.mockResolvedValueOnce(reply());
    expect(
      await call('http:send', {
        sendId: 'n',
        collectionVariables: [{ id: 'v', name: 'page', value: '2' }],
        ...without
      })
    ).toMatchObject({ kind: 'reply' });
  });

  it('leaves out a body that is too long', async () => {
    const request = { ...without.request, body: { kind: 'text', text: 'x'.repeat(70_000) } };
    await send(reply(), { request });
    const [{ id }] = await history();
    const entry = (await call('http:history-get', { id })) as HttpHistoryEntry;
    expect(entry.isBodyLeftOut).toBe(true);
    expect(entry.template.body).toBeUndefined();
  });
});

describe('the proxy of an environment', () => {
  it('keeps its password in main', async () => {
    const network = {
      ...networkFormOf(DEFAULT_NETWORK),
      proxy: { url: 'http://p.test:1', username: 'me', password: 'hunter2', bypass: [] }
    };
    const { id } = await save(change({ network }));
    const [saved] = await list();
    expect(JSON.stringify(saved)).not.toContain('hunter2');
    expect(saved.network.proxy).toMatchObject({ url: 'http://p.test:1', hasPassword: true });
    await save(change({ id, network: saved.network }));
    expect(sealedFields(id).network).toMatchObject({ proxy: { password: 'hunter2' } });
    const broken = { ...network, proxy: { url: 'p.test', bypass: [] } };
    await expect(save(change({ id, network: broken }))).rejects.toThrow('http://proxy.example.com');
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

describe('importing and exporting', () => {
  const read = (request: object) => call('http:import-read', request);

  it('reads only a file the user picked, whatever path the window names', async () => {
    dialogMock.mockResolvedValueOnce({ filePaths: ['/picked.json'] });
    await read({ path: '/etc/passwd' });
    const importId = expect.any(String) as string;
    const source = { kind: 'file', path: '/picked.json' };
    expect(engineMock.call).toHaveBeenLastCalledWith('import-read', { importId, source });
  });

  it('answers nothing when no file was picked', async () => {
    engineMock.call.mockClear();
    dialogMock.mockResolvedValueOnce({ filePaths: [] });
    expect(await read({})).toBeUndefined();
    expect(engineMock.call).not.toHaveBeenCalled();
  });

  it('exports to where the user says, under a name that is no path', async () => {
    const request = { content: '{}', name: '../Shop' };
    expect(await call('http:export-save', request)).toBe(false);
    expect(saveDialogMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultPath: '_Shop.json' })
    );
    await call('http:export-save', { ...request, name: '..' });
    expect(saveDialogMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultPath: 'collection.json' })
    );
    saveDialogMock.mockResolvedValueOnce({ canceled: false, filePath: '/out.json' });
    expect(await call('http:export-save', request)).toBe(true);
    expect(engineMock.call).toHaveBeenLastCalledWith('export-write', {
      ...request,
      path: '/out.json'
    });
  });
});
