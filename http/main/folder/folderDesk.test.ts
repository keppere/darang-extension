import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { parseCollection, serializeCollection } from '@ext/http/shared/collectionDocument';
import { addFolder, addRequest, deleteItem, editRequest } from '@ext/http/shared/collectionEdits';
import type { FolderPlan } from '@ext/http/shared/folder/folder.types';
import { FolderDesk, type CollectionText, type PlanFolderParams } from './folderDesk';

const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
const TOKEN = 'ghp_123456789012345678901234567890123456';

let root: string;
let desk: FolderDesk;
let nextPlan = 0;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'darang-folder-'));
  desk = new FolderDesk(silent);
});
afterEach(() => rm(root, { recursive: true, force: true }));

type Edit = (collection: HttpCollection) => HttpCollection;
const empty: HttpCollection = { type: 'http-collection', version: 1, variables: [], items: [] };
const shop = addRequest(
  addRequest(addFolder(empty, { id: 'f', name: 'Users' }), {
    id: 'a',
    name: 'List',
    parentId: 'f'
  }),
  { id: 'b', name: 'Health' }
);
const url =
  (id: string, value: string): Edit =>
  collection =>
    editRequest(collection, id, request => ({ ...request, url: value }));
const text = (collection: HttpCollection): CollectionText => ({
  name: 'Shop',
  content: serializeCollection(collection)
});

async function plan(params: Partial<PlanFolderParams>): Promise<FolderPlan & { kind: 'plan' }> {
  const result = await desk.plan({
    planId: `p${nextPlan++}`,
    root,
    direction: 'write',
    choices: {},
    ...params
  });
  if (result.kind !== 'plan') throw new Error(result.problems.join('\n'));
  return result;
}

/** Writes, and answers with what the next comparison starts from. */
async function write(collection: HttpCollection, base?: CollectionText): Promise<CollectionText> {
  const { planId } = await plan({ collection: text(collection), base });
  await desk.write(planId, []);
  return desk.settled(planId);
}

const files = async (): Promise<string[]> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => !entry.isDirectory())
    .map(entry =>
      join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .replaceAll('\\', '/')
    )
    .sort();
};
const edit = async (path: string, change: (text: string) => string): Promise<void> => {
  const file = join(root, path);
  await writeFile(file, change(await readFile(file, 'utf8')));
};
const urlOf = (content: string, id: string): string | undefined => {
  const parsed = parseCollection(content);
  const item = parsed.ok ? parsed.collection.items.find(each => each.id === id) : undefined;
  return item?.kind === 'request' ? item.request.url : undefined;
};

describe('writing', () => {
  it('shows the files first, writes them, and then has nothing to do', async () => {
    const { changes, planId } = await plan({ collection: text(shop) });
    expect(changes.map(({ change, file }) => [change, file])).toEqual([
      ['added', 'collection.yaml'],
      ['added', 'Users/folder.yaml'],
      ['added', 'Users/List.yaml'],
      ['added', 'Health.yaml']
    ]);
    expect(await files()).toEqual([]);
    await desk.write(planId, []);
    expect(await files()).toEqual([
      'Health.yaml',
      'Users/List.yaml',
      'Users/folder.yaml',
      'collection.yaml'
    ]);
    const again = await plan({ collection: text(shop), base: desk.settled(planId) });
    expect(again).toMatchObject({ changeCount: 0, conflicts: [], pendingCount: 0 });
  });

  it('removes the files of what is gone, and leaves what is not its own', async () => {
    await mkdir(join(root, '.git'));
    await writeFile(join(root, '.git', 'config'), 'x');
    await writeFile(join(root, 'README.md'), 'read me');
    await writeFile(join(root, 'openapi.yaml'), 'openapi: 3.1.0');
    const base = await write(shop);
    await writeFile(join(root, 'Users', 'notes.txt'), 'mine');
    const gone = await plan({ collection: text(deleteItem(shop, 'f')), base });
    expect(gone.changes.map(({ change, file }) => [change, file])).toEqual([
      ['removed', 'Users/folder.yaml'],
      ['removed', 'Users/List.yaml']
    ]);
    expect(gone.leftAlone).toEqual(['Users/notes.txt', 'openapi.yaml']);
    await desk.write(gone.planId, []);
    expect(await files()).toEqual([
      '.git/config',
      'Health.yaml',
      'README.md',
      'Users/notes.txt',
      'collection.yaml',
      'openapi.yaml'
    ]);
    await rm(join(root, 'Users'), { recursive: true });
    await write(shop, desk.settled(gone.planId));
    await write(deleteItem(shop, 'f'), text(shop));
    expect(await readdir(root)).not.toContain('Users');
  });

  it('writes nothing when the folder changed since the changes were shown', async () => {
    const base = await write(shop);
    const { planId } = await plan({ collection: text(url('b', 'x')(shop)), base });
    await edit('Users/List.yaml', old => `${old}# later\n`);
    await expect(desk.write(planId, [])).rejects.toThrow('changed meanwhile');
    expect(await readFile(join(root, 'Health.yaml'), 'utf8')).not.toContain('url: x');
  });

  it('is stopped by each credential until it is confirmed, and never writes the path of a file', async () => {
    const collection = editRequest(
      url('a', `https://a.test/?token=${TOKEN}`)(shop),
      'b',
      request => ({
        ...request,
        headers: [{ id: 'h', name: 'Authorization', value: 'Bearer hunter2' }],
        body: { kind: 'file', path: '/home/me/key.pem' }
      })
    );
    const { planId, secrets } = await plan({ collection: text(collection) });
    expect(secrets.map(({ label, itemId }) => [label, itemId])).toEqual([
      ['List', 'a'],
      ['Health', 'b']
    ]);
    await expect(desk.write(planId, [secrets[0].key])).rejects.toThrow('Health holds a credential');
    expect(await files()).toEqual([]);
    await desk.write(
      planId,
      secrets.map(({ key }) => key)
    );
    expect(await readFile(join(root, 'Health.yaml'), 'utf8')).not.toContain('/home/me');
    // It is in the folder already: a change of something else does not give it away again.
    const next = addRequest(collection, { id: 'n', name: 'New' });
    const later = await plan({ collection: text(next), base: desk.settled(planId) });
    expect(later).toMatchObject({ secrets: [], changeCount: 1 });
  });

  it('stops when a file of somebody else has the name of its own, or cannot be read any more', async () => {
    await writeFile(join(root, 'Collection.yaml'), 'mine: 1\n');
    await expect(plan({ collection: text(shop) })).rejects.toThrow('Collection.yaml is not a file');
    await rm(join(root, 'Collection.yaml'));
    const { planId } = await plan({ collection: text(shop) });
    await writeFile(join(root, 'Health.yaml'), Buffer.from([0xff, 0xfe]));
    await expect(desk.write(planId, [])).rejects.toThrow('changed meanwhile');
  });

  it('is not stopped by what is in the directories of others', async () => {
    await mkdir(join(root, 'assets'));
    await writeFile(join(root, 'assets', 'odd.yaml'), Buffer.from([0xff, 0xfe]));
    await expect(plan({ collection: text(shop) })).resolves.toMatchObject({
      leftAlone: ['assets']
    });
  });

  it('says in words that it may not write there', async () => {
    const { planId } = await plan({ collection: text(shop) });
    await chmod(root, 0o500);
    try {
      await expect(desk.write(planId, [])).rejects.toThrow(
        /^collection\.yaml was not written\. You have no permission to write there\.$/
      );
    } finally {
      await chmod(root, 0o700);
    }
  });

  it('cleans up after a write that was stopped', async () => {
    const base = await write(shop);
    await writeFile(join(root, 'Health.yaml.0a1b2c3d.part'), 'half');
    await write(url('b', 'x')(shop), base);
    expect(await files()).toHaveLength(4);
  });
});

describe('reading', () => {
  it('opens a folder as a new collection', async () => {
    await write(shop);
    const { planId, name, changeCount } = await plan({ direction: 'read' });
    expect([name, changeCount]).toEqual(['Shop', 4]);
    expect(desk.take(planId)).toEqual({ name: 'Shop', content: expect.stringContaining('"List"') });
  });

  it('takes a change of a file, and keeps the paths of this device', async () => {
    const collection = editRequest(shop, 'a', request => ({
      ...request,
      body: { kind: 'file', path: '/home/me/x.bin' }
    }));
    const base = await write(collection);
    await edit('Users/List.yaml', old => old.replace('url: ""', 'url: https://b.test'));
    const { planId, changes } = await plan({
      direction: 'read',
      collection: text(collection),
      base
    });
    expect(changes).toEqual([{ change: 'changed', label: 'Users / List' }]);
    const { content } = desk.take(planId);
    expect(urlOf(content, 'a')).toBe('https://b.test');
    expect(content).toContain('/home/me/x.bin');
  });

  it('takes nothing over while one file cannot be read', async () => {
    const base = await write(shop);
    await edit('Health.yaml', old => `<<<<<<< HEAD\n${old}=======\n>>>>>>> x\n`);
    await writeFile(join(root, 'Users', 'bad.yaml'), Buffer.from([0x61, 0xff]));
    const result = await desk.plan({
      planId: 'x',
      root,
      direction: 'read',
      collection: text(shop),
      base,
      choices: {}
    });
    expect(result).toMatchObject({
      kind: 'problems',
      problems: [
        expect.stringContaining('Users/bad.yaml cannot be read. It is not text in UTF-8'),
        expect.stringContaining('Health.yaml has a merge conflict marker in line 1')
      ]
    });
    expect(() => desk.take('x')).toThrow('out of date');
  });

  it('does not take a missing collection, or a folder without its own file, for deletions', async () => {
    const base = await write(shop);
    const read = { direction: 'read', collection: text(shop), base } as const;
    await rm(join(root, 'Users', 'folder.yaml'));
    await expect(plan(read)).rejects.toThrow('Users/folder.yaml is missing');
    await rm(join(root, 'collection.yaml'));
    await expect(plan(read)).rejects.toThrow('collection.yaml is missing');
    await expect(plan({ ...read, direction: 'write' })).rejects.toThrow('is missing');
    await rm(root, { recursive: true });
    await expect(plan(read)).rejects.toThrow('is not there any more');
  });

  it('follows no link', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'darang-outside-'));
    try {
      const base = await write(shop);
      await writeFile(join(outside, 'folder.yaml'), 'kind: folder\nid: o\nname: out\n');
      await writeFile(join(outside, 'secret.yaml'), 'kind: request\nid: s\nname: secret\n');
      await symlink(outside, join(root, 'Linked'));
      await symlink(join(outside, 'secret.yaml'), join(root, 'one.yaml'));
      const read = await plan({ direction: 'read', collection: text(shop), base });
      expect(read).toMatchObject({ changeCount: 0, leftAlone: ['Linked', 'one.yaml'] });
      await write(addFolder(shop, { id: 'l', name: 'Linked' }), base);
      expect(await readdir(outside)).toHaveLength(2);
      expect(await files()).toContain('Linked-2/folder.yaml');
    } finally {
      await rm(outside, { recursive: true });
    }
  });
});

describe('both sides changed', () => {
  it('keeps the changes of both, each way, and compares with the right state after it', async () => {
    const base = await write(shop);
    await edit('Users/List.yaml', old => old.replace('url: ""', 'url: theirs'));
    const mine = url('b', 'mine')(shop);
    const out = await plan({ collection: text(mine), base });
    expect(out).toMatchObject({ changeCount: 1, pendingCount: 1, conflicts: [] });
    await desk.write(out.planId, []);
    expect(await readFile(join(root, 'Users/List.yaml'), 'utf8')).toContain('url: theirs');
    const back = await plan({
      direction: 'read',
      collection: text(mine),
      base: desk.settled(out.planId)
    });
    expect(back).toMatchObject({ changeCount: 1, pendingCount: 0, conflicts: [] });
    const { content } = desk.take(back.planId);
    expect([urlOf(content, 'a'), urlOf(content, 'b')]).toEqual(['theirs', 'mine']);
  });

  it('does nothing before each conflict is decided', async () => {
    const base = await write(shop);
    await edit('Health.yaml', old => old.replace('url: ""', 'url: theirs'));
    const params = { collection: text(url('b', 'mine')(shop)), base };
    const open = await plan({ ...params, direction: 'read' });
    expect(open.conflicts).toMatchObject([{ key: 'b', label: 'Health', places: ['request.url'] }]);
    expect(() => desk.take(open.planId)).toThrow('Choose which side');
    const undecided = await plan(params);
    await expect(desk.write(undecided.planId, [])).rejects.toThrow('Choose which side');
    const decided = await plan({ ...params, direction: 'read', choices: { b: 'folder' } });
    expect(urlOf(desk.take(decided.planId).content, 'b')).toBe('theirs');
  });
});

it('says what a folder holds before it is linked', async () => {
  await writeFile(join(root, 'README.md'), '');
  await writeFile(join(root, '.gitignore'), '');
  expect(await desk.inspect(root)).toEqual({ holds: 'nothing', examples: [] });
  await writeFile(join(root, 'photo.png'), '');
  expect(await desk.inspect(root)).toEqual({ holds: 'other-files', examples: ['photo.png'] });
  await write(shop);
  expect((await desk.inspect(root)).holds).toBe('collection');
});

it('plans and writes a collection near the largest size within a few seconds', async () => {
  let big = empty;
  const items = Array.from({ length: 1500 }, (_, index) => ({
    kind: 'request' as const,
    id: `r${index}`,
    name: `Request ${index % 700}`,
    request: {
      method: 'POST',
      url: `https://a.test/${index}`,
      params: [],
      headers: [],
      body: { kind: 'json' as const, text: '{\n  "name": "value"\n}\n'.repeat(35) }
    }
  }));
  big = { ...empty, items };
  const started = performance.now();
  const base = await write(big);
  await plan({ direction: 'read', collection: text(big), base });
  expect(performance.now() - started).toBeLessThan(20_000);
}, 40_000);
