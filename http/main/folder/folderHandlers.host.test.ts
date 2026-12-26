import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dbRef, openDialog } = vi.hoisted(() => ({
  dbRef: { db: null as Database.Database | null },
  openDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/work/api'] }))
}));
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: openDialog }
}));
vi.mock('@host/main/localDatabase', () => ({ getLocalDb: () => dbRef.db }));

import type { ExtensionIpc } from '@host/main/ipc';
import { HTTP_LOCAL_TABLES } from '@ext/http/shared/localTables';
import type { FolderPick, FolderPlan } from '@ext/http/shared/folder/folder.types';
import { registerFolderHandlers } from './folderHandlers';

type Handler = (request?: unknown, event?: unknown) => Promise<unknown>;
const handlers = new Map<string, Handler>();
const call = <T>(channel: string, request?: unknown): Promise<T> =>
  handlers.get(channel)?.(request, { sender: {} }) as Promise<T>;

const engineCall = vi.fn<(method: string, params: Record<string, unknown>) => Promise<unknown>>();
let planned: object;

beforeEach(() => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE documents (id TEXT PRIMARY KEY, isDeleted INTEGER DEFAULT 0)');
  db.exec("INSERT INTO documents VALUES ('c1', 0), ('gone', 1)");
  for (const { ddl } of HTTP_LOCAL_TABLES) db.exec(ddl);
  dbRef.db = db;
  handlers.clear();
  planned = { kind: 'plan', changeCount: 1, conflicts: [] };
  engineCall.mockReset().mockImplementation(async (method, params) => {
    if (method === 'folder-inspect') return { holds: 'nothing', examples: [] };
    if (method === 'folder-plan') return { ...planned, planId: params.planId };
    if (method === 'folder-settled') return { name: 'Shop', content: '{}' };
    return undefined;
  });
  const ipc = { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) };
  registerFolderHandlers(ipc as unknown as ExtensionIpc, { call: engineCall as never });
});

const connect = async (collectionId = 'c1'): Promise<void> => {
  const { pickId } = await call<FolderPick>('http:folder-pick');
  await call('http:folder-connect', { pickId, collectionId });
};
const plan = (source: object, direction = 'write') =>
  call<FolderPlan & { planId: string }>('http:folder-plan', { direction, source, choices: {} });
const planParams = () =>
  engineCall.mock.calls.filter(([method]) => method === 'folder-plan').at(-1)?.[1];

describe('the link of a collection', () => {
  it('is to a folder picked in the dialog, and is forgotten with the collection', async () => {
    await connect();
    await connect('gone');
    expect(await call('http:folder-links')).toEqual([{ collectionId: 'c1', path: '/work/api' }]);
    await call('http:folder-disconnect', { collectionId: 'c1' });
    expect(await call('http:folder-links')).toEqual([]);
  });

  it('is needed for a plan, whatever path the window sends', async () => {
    await expect(plan({ collectionId: 'c1', path: '/etc' })).rejects.toThrow('not connected');
    await expect(plan({ pickId: '/etc' })).rejects.toThrow('Choose the folder again');
  });

  it('is not made when no folder was picked', async () => {
    openDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await call('http:folder-pick')).toBeUndefined();
  });
});

describe('what the next comparison starts from', () => {
  it('is remembered after a write', async () => {
    await connect();
    const { planId } = await plan({ collectionId: 'c1' });
    expect(planParams()).toMatchObject({ root: '/work/api', base: undefined });
    await call('http:folder-write', { planId, acceptedSecrets: [] });
    await plan({ collectionId: 'c1' });
    expect(planParams()).toMatchObject({ base: { name: 'Shop', content: '{}' } });
  });

  it('is not remembered when the write failed', async () => {
    await connect();
    const { planId } = await plan({ collectionId: 'c1' });
    engineCall.mockRejectedValueOnce(new Error('disk full'));
    await expect(call('http:folder-write', { planId, acceptedSecrets: [] })).rejects.toThrow(
      'disk'
    );
    await plan({ collectionId: 'c1' });
    expect(planParams()).toMatchObject({ base: undefined });
  });

  it('is remembered though the window looked at something else meanwhile', async () => {
    await connect();
    const { planId } = await plan({ collectionId: 'c1' });
    const writing = call('http:folder-write', { planId, acceptedSecrets: [] });
    await plan({ collectionId: 'c1' });
    await writing;
    await plan({ collectionId: 'c1' });
    expect(planParams()).toMatchObject({ base: { name: 'Shop' } });
  });

  it('is not made anew by a write after the link was removed', async () => {
    await connect();
    const { planId } = await plan({ collectionId: 'c1' });
    await call('http:folder-disconnect', { collectionId: 'c1' });
    await expect(call('http:folder-write', { planId, acceptedSecrets: [] })).rejects.toThrow();
    expect(await call('http:folder-links')).toEqual([]);
  });

  it('is not made anew when the link was removed while the folder was read', async () => {
    await connect();
    planned = { kind: 'plan', changeCount: 0, conflicts: [] };
    const planning = plan({ collectionId: 'c1' });
    await call('http:folder-disconnect', { collectionId: 'c1' });
    await expect(planning).rejects.toThrow('not connected');
    expect(await call('http:folder-links')).toEqual([]);
  });

  it('is not given to another collection than the one that was compared', async () => {
    await connect();
    const { planId } = await plan({ collectionId: 'c1' }, 'read');
    await expect(call('http:folder-taken', { planId, collectionId: 'c2' })).rejects.toThrow(
      'another collection'
    );
    expect(await call('http:folder-links')).toHaveLength(1);
  });

  it('is remembered when there is nothing to do', async () => {
    await connect();
    planned = { kind: 'plan', changeCount: 0, conflicts: [] };
    await plan({ collectionId: 'c1' });
    await plan({ collectionId: 'c1' });
    expect(planParams()).toMatchObject({ base: { name: 'Shop' } });
  });

  it('comes with the link of a folder that was opened as a collection', async () => {
    const { pickId } = await call<FolderPick>('http:folder-pick');
    const { planId } = await plan({ pickId }, 'read');
    await call('http:folder-taken', { planId, collectionId: 'c1' });
    expect(await call('http:folder-links')).toHaveLength(1);
    await expect(
      call('http:folder-taken', { planId: 'older', collectionId: 'c1' })
    ).rejects.toThrow('out of date');
  });
});
