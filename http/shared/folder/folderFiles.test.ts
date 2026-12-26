import { describe, expect, it } from 'vitest';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  areCollectionsEquivalent,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import {
  addFolder,
  addRequest,
  chooseItemEnvironment,
  deleteItem,
  editRequest,
  editValues,
  moveItem,
  renameItem
} from '@ext/http/shared/collectionEdits';
import { nameKey } from './fileNames';
import { EMPTY_FOLDER, planWrite } from './planWrite';
import { readFolder, type FolderContents, type FolderText } from './readFolder';
import { contentOf, nameOf, snapshotOf, withDevicePaths, type Snapshot } from './snapshot';
import { randomCollection, seeded } from './testing/randomCollection';

const snap = (collection: HttpCollection, name = 'Shop'): Snapshot =>
  snapshotOf(name, serializeCollection(collection));

function contents(files: ReadonlyMap<string, string>): FolderContents {
  const read = readFolder([...files].map(([path, text]) => ({ path, text })));
  if (!read.ok) throw new Error(read.problems.join('\n'));
  return read.contents;
}

/** A folder in memory. */
function write(files: Map<string, string>, target: Snapshot, foreign: string[] = []) {
  const plan = planWrite(target, files.size === 0 ? EMPTY_FOLDER : contents(files), foreign);
  for (const { path, text } of plan.writes) files.set(path, text);
  for (const path of plan.removals) files.delete(path);
  return { written: plan.writes.map(({ path }) => path), removed: plan.removals, plan };
}

const empty: HttpCollection = { type: 'http-collection', version: 1, variables: [], items: [] };
const shop = [
  (c: HttpCollection) => addFolder(c, { id: 'f', name: 'Users' }),
  (c: HttpCollection) => addRequest(c, { id: 'a', name: 'List', parentId: 'f' }),
  (c: HttpCollection) => addRequest(c, { id: 'b', name: 'Get', parentId: 'f' }),
  (c: HttpCollection) => addRequest(c, { id: 'c', name: 'Health' }),
  (c: HttpCollection) => addRequest(c, { id: 'd', name: 'Login' })
].reduce((collection, edit) => edit(collection), empty);

const started = (): Map<string, string> => {
  const files = new Map<string, string>();
  write(files, snap(shop));
  return files;
};

describe('a collection as files', () => {
  it('has a file for each request and a directory for each folder', () => {
    const files = started();
    expect([...files.keys()]).toEqual([
      'collection.yaml',
      'Users/folder.yaml',
      'Users/List.yaml',
      'Users/Get.yaml',
      'Health.yaml',
      'Login.yaml'
    ]);
    expect(files.get('collection.yaml')).toBe(
      'type: http-collection\nlayout: 1\nversion: 1\nname: Shop\nvariables: []\n'
    );
    expect(files.get('Users/folder.yaml')).toBe('kind: folder\nid: f\nname: Users\norder: 1000\n');
  });

  it.each([11, 12, 13, 14, 15])(
    'reads back what was written, whatever the collection holds, and then has nothing to write (seed %i)',
    seed => {
      const random = seeded(seed);
      for (let round = 0; round < 30; round++) {
        const target = snap(randomCollection(random, 12));
        const files = new Map<string, string>();
        write(files, target);
        const { snapshot } = contents(files);
        const [read, wanted] = [snapshot, target].map(each => ({
          name: nameOf(each),
          content: contentOf(each)
        }));
        expect(areCollectionsEquivalent(read, wanted)).toBe(true);
        expect([...snapshot.items.keys()]).toEqual([...target.items.keys()]);
        expect(write(files, snapshot).written).toEqual([]);
        const keys = [...files.keys()].map(nameKey);
        expect(new Set(keys).size).toBe(keys.length);
        for (const text of files.values()) {
          expect(text.endsWith('\n')).toBe(true);
          expect(text).not.toMatch(/\r/);
        }
      }
    }
  );

  it.each([5, 6, 7])('gets from any collection to any other one (seed %i)', seed => {
    const random = seeded(seed);
    const files = new Map<string, string>();
    for (let round = 0; round < 40; round++) {
      const target = snap(randomCollection(random, 10));
      write(files, target);
      expect(contents(files).snapshot).toEqual(target);
    }
  });

  it('writes the same files each time', () => {
    expect([...started()]).toEqual([...started()]);
  });

  it('has the environment and values of each request and folder, and finds them again', () => {
    let own = chooseItemEnvironment(shop, 'f', 'e1');
    own = chooseItemEnvironment(own, 'a', 'e2');
    own = editValues(own, 'a', [{ id: 'v', name: 'limit', value: '5' }]);
    const files = new Map<string, string>();
    write(files, snap(own));
    expect(files.get('Users/folder.yaml')).toContain('environmentId: e1');
    expect(files.get('Users/List.yaml')).toContain('environmentId: e2');
    expect(contents(files).snapshot).toEqual(snap(own));
  });

  it('leaves out the paths of files on this device, and finds them again', () => {
    const withFile = editRequest(shop, 'c', request => ({
      ...request,
      body: { kind: 'file', path: '/home/me/x.bin' }
    }));
    const both = editRequest(withFile, 'd', request => ({
      ...request,
      body: {
        kind: 'multipart',
        parts: [{ kind: 'file', id: 'p', name: 'upload', path: '/home/me/y.bin' }]
      }
    }));
    const files = new Map<string, string>();
    write(files, snap(both));
    expect([...files.values()].join('')).not.toContain('/home/me');
    expect(files.get('Login.yaml')).toContain('name: upload');
    const filled = withDevicePaths(contents(files).snapshot, serializeCollection(both));
    const parsed = parseCollection(contentOf(filled));
    expect(parsed.ok && parsed.collection.items).toEqual(
      expect.arrayContaining(both.items.map(item => expect.objectContaining({ id: item.id })))
    );
    expect(contentOf(filled)).toContain('/home/me/x.bin');
    expect(contentOf(filled)).toContain('/home/me/y.bin');
  });
});

describe('what a change touches', () => {
  it('is one file for a changed, added, moved or renamed request', () => {
    const edited = editRequest(shop, 'a', request => ({ ...request, url: 'https://a.test' }));
    expect(write(started(), snap(edited))).toMatchObject({
      written: ['Users/List.yaml'],
      removed: []
    });
    const added = addRequest(shop, { id: 'n', name: 'New', parentId: 'f' });
    expect(write(started(), snap(added)).written).toEqual(['Users/New.yaml']);
    const reordered = moveItem(shop, 'd', { beforeId: 'c' });
    const moved = write(started(), snap(reordered));
    expect(moved.written).toEqual(['Login.yaml']);
    expect(moved.plan.changes).toEqual([{ change: 'moved', label: 'Login', file: 'Login.yaml' }]);
    const intoFolder = moveItem(shop, 'd', { parentId: 'f' });
    expect(write(started(), snap(intoFolder))).toMatchObject({
      written: ['Users/Login.yaml'],
      removed: ['Login.yaml']
    });
    const renamed = renameItem(shop, 'a', 'All');
    expect(write(started(), snap(renamed))).toMatchObject({
      written: ['Users/All.yaml'],
      removed: ['Users/List.yaml']
    });
  });

  it('is one file for a deleted request, and only files of the collection', () => {
    expect(write(started(), snap(deleteItem(shop, 'a')), ['Users/notes.txt'])).toMatchObject({
      written: [],
      removed: ['Users/List.yaml']
    });
  });

  it('is nothing where only the look of a file is another, and comments move along', () => {
    const files = started();
    const text = `# ours\r\n${files.get('Users/List.yaml')?.replaceAll('\n', '\r\n')}`;
    files.set('Users/List.yaml', text);
    expect(write(files, snap(shop)).written).toEqual([]);
    write(files, snap(renameItem(shop, 'f', 'People')));
    expect(files.get('People/List.yaml')).toBe(text);
    expect([...files.keys()].some(path => path.startsWith('Users/'))).toBe(false);
  });

  it('keeps the name a person gave a file, until the request is renamed', () => {
    const files = started();
    files.set('Users/all-of-them.yaml', files.get('Users/List.yaml') ?? '');
    files.delete('Users/List.yaml');
    expect(write(files, snap(shop)).written).toEqual([]);
    expect(write(files, snap(renameItem(shop, 'a', 'Every'))).written).toEqual([
      'Users/Every.yaml'
    ]);
  });
});

describe('names that clash', () => {
  const twins = ['List', 'list', 'LIST', 'CON'].reduce(
    (collection, name, index) => addRequest(collection, { id: `${index}`, name }),
    empty
  );

  it('counts, and keeps the count when the first is gone', () => {
    const files = new Map<string, string>();
    expect(write(files, snap(twins)).written.slice(1)).toEqual([
      'List.yaml',
      'list-2.yaml',
      'LIST-3.yaml',
      '_CON.yaml'
    ]);
    expect(write(files, snap(deleteItem(twins, '0')))).toMatchObject({
      written: [],
      removed: ['List.yaml']
    });
  });

  it('takes no name of a file that is not its own, and none that differs from its old one in case only', () => {
    const files = started();
    const added = addRequest(shop, { id: 'n', name: 'Notes' });
    expect(write(files, snap(added), ['notes.yaml']).written).toEqual(['Notes-2.yaml']);
    const recased = write(started(), snap(renameItem(shop, 'c', 'HEALTH')));
    expect(recased).toMatchObject({ written: ['HEALTH-2.yaml'], removed: ['Health.yaml'] });
  });

  it('puts no directory where a file is that goes afterwards, and no file where a directory is', () => {
    const files = started();
    const folder = addFolder(deleteItem(shop, 'c'), { id: 'n', name: 'Health.yaml' });
    expect(write(files, snap(folder)).written).toContain('Health.yaml-2/folder.yaml');
    files.clear();
    write(files, snap(addFolder(empty, { id: 'n', name: 'Health.yaml' })));
    const request = addRequest(empty, { id: 'c', name: 'Health' });
    expect(write(files, snap(request)).written).toEqual(['Health-2.yaml']);
  });

  it('never gives a request the name of the file of its folder', () => {
    const files = started();
    files.set('folder.yaml', files.get('Health.yaml') ?? '');
    files.delete('Health.yaml');
    const moved = moveItem(shop, 'c', { parentId: 'f' });
    expect(write(files, snap(moved)).written).toEqual(['Users/Health.yaml']);
  });

  it('gives files without a number one when their names no longer say the order', () => {
    const files = started();
    for (const [path, text] of files) files.set(path, text.replace(/^order: .*\n/m, ''));
    files.set('Alpha.yaml', (files.get('Health.yaml') ?? '').replace('Health', 'Alpha'));
    files.delete('Health.yaml');
    const target = contents(files).snapshot;
    const items = new Map(target.items);
    items.set('c', { ...items.get('c'), name: 'Zebra' });
    const renamed = { ...target, items };
    write(files, renamed);
    expect([...contents(files).snapshot.items.keys()]).toEqual([...items.keys()]);
  });

  it('swaps two names', () => {
    const files = started();
    const swapped = renameItem(renameItem(shop, 'c', 'Login'), 'd', 'Health');
    expect(write(files, snap(swapped))).toMatchObject({
      written: ['Login.yaml', 'Health.yaml'],
      removed: []
    });
    expect(contents(files).snapshot).toEqual(snap(swapped));
  });
});

describe('a folder someone else wrote', () => {
  const problems = (change: (files: Map<string, string>) => void): string[] => {
    const files = started();
    change(files);
    const read = readFolder([...files].map(([path, text]): FolderText => ({ path, text })));
    return read.ok ? [] : read.problems;
  };
  const inList = (change: (text: string) => string) => (files: Map<string, string>) => {
    files.set('Users/List.yaml', change(files.get('Users/List.yaml') ?? ''));
  };

  it.each<[string, (files: Map<string, string>) => void, string]>([
    ['a marker', inList(text => `<<<<<<< HEAD\n${text}`), 'Users/List.yaml has a merge conflict'],
    [
      'no id',
      inList(text => text.replace('id: a\n', '')),
      'Users/List.yaml: has no "id". Add a line such as "id: my-request"'
    ],
    ['a number for an id', inList(text => text.replace('id: a\n', 'id: 5\n')), 'Put it in quotes'],
    ['no kind', inList(text => text.replace('kind: request\n', '')), 'has no "kind"'],
    ['a key twice', inList(text => `${text}id: b\n`), 'Users/List.yaml has "id" twice'],
    [
      'a copied file',
      files => files.set('Copy.yaml', files.get('Health.yaml') ?? ''),
      'Health.yaml and Copy.yaml have the same id'
    ],
    [
      'no list',
      inList(text => text.replace('params: []', 'params: x')),
      '"params" has to be a list'
    ],
    [
      'no body',
      inList(text => text.replace('params: []', 'params: []\n  body: x')),
      '"body" has to hold'
    ],
    [
      'a script that is no record',
      inList(text => text.replace('scripts: {}', 'scripts:\n  before: run()')),
      '"before" has to hold'
    ],
    [
      'ids in a list',
      inList(text => text.replace('params: []', 'params: [{id: x, name: a}, {id: x, name: b}]')),
      'have the id "x"'
    ],
    ['no collection file', files => files.delete('collection.yaml'), 'collection.yaml is missing'],
    [
      'a later layout',
      files => files.set('collection.yaml', 'type: http-collection\nversion: 1\nlayout: 2\n'),
      'later version'
    ],
    [
      'a later format',
      files => files.set('collection.yaml', 'type: http-collection\nversion: 2\nlayout: 1\n'),
      'later version'
    ]
  ])('is refused by name with %s', (_what, change, problem) => {
    expect(problems(change).join('\n')).toContain(problem);
  });

  it('says all that is wrong at once', () => {
    expect(
      problems(files => {
        files.set('Health.yaml', 'a: [');
        files.set('Login.yaml', '- x');
      })
    ).toHaveLength(2);
  });

  it('puts files without a number last, and reads plain values as text', () => {
    const files = started();
    files.set(
      'by-hand.yaml',
      'kind: request\nid: h\nname: 2024\nrequest:\n  url: https://a.test\n  headers:\n    - { name: X-Version, value: 1.10 }\n'
    );
    const { snapshot } = contents(files);
    expect([...snapshot.items.keys()].at(-1)).toBe('h');
    expect(snapshot.items.get('h')).toMatchObject({
      name: '2024',
      request: { method: 'GET', headers: [{ name: 'X-Version', value: '1.10' }] }
    });
    expect(write(files, snapshot).written).toEqual([]);
  });

  it('lets other YAML files be', () => {
    const files = started();
    files.set('openapi.yaml', 'openapi: 3.1.0\n');
    expect(contents(files).others).toEqual(['openapi.yaml']);
    expect(write(files, snap(empty)).removed).not.toContain('openapi.yaml');
  });
});
