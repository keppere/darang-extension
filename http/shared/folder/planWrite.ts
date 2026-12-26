import {
  COLLECTION_TYPE,
  COLLECTION_VERSION,
  isSameJson
} from '@ext/http/shared/collectionDocument';
import { withoutParent } from './compareSnapshots';
import {
  COLLECTION_FILE,
  FILE_EXTENSION,
  fileStem,
  FOLDER_FILE,
  freeFileName,
  nameKey
} from './fileNames';
import type { FolderChange } from './folder.types';
import { assignOrder } from './order';
import {
  directoryOf,
  LAYOUT_VERSION,
  listedIn,
  positionsIn,
  readFolder,
  type FolderContents,
  type FolderText,
  type ItemFile
} from './readFolder';
import {
  childrenOf,
  COLLECTION_KEY,
  emptySnapshot,
  labelOf,
  nameOf,
  parentOf,
  type Parent,
  type Snapshot
} from './snapshot';
import { writeYaml, type JsonRecord } from './yamlText';

/** As deep as folders go. Windows allows 260 characters for a whole path. */
export const MAX_FOLDER_DEPTH = 32;

export interface FolderWrite extends FolderText {
  /** The item, or `COLLECTION_KEY`. */
  readonly key: string;
}

export interface WritePlan {
  readonly writes: readonly FolderWrite[];
  /** Files of items that are gone or have moved. Darang wrote or read each of them as part of this collection. */
  readonly removals: readonly string[];
  readonly changes: readonly FolderChange[];
}

export const EMPTY_FOLDER: FolderContents = {
  snapshot: emptySnapshot(),
  files: new Map(),
  others: []
};

/** The names in each directory: of files Darang does not know, and of its own. */
class Names {
  private readonly foreign = new Map<string, Set<string>>();
  private readonly own = new Map<string, Map<string, { name: string; isDirectory: boolean }>>();
  private readonly given = new Map<string, Set<string>>();

  constructor(files: Iterable<ItemFile>, foreignPaths: Iterable<string>) {
    for (const path of foreignPaths) {
      const names = this.foreign.get(directoryOf(path)) ?? new Set();
      names.add(nameKey(path.slice(directoryOf(path).length)));
      this.foreign.set(directoryOf(path), names);
    }
    for (const { path } of files) {
      const directory = listedIn(path);
      const [name, ...inside] = path.slice(directory.length).split('/');
      const names = this.own.get(directory) ?? new Map();
      names.set(nameKey(name), { name, isDirectory: inside.length > 0 });
      this.own.set(directory, names);
    }
  }

  isFree(directory: string, name: string, isDirectory: boolean): boolean {
    const key = nameKey(name);
    if (key === FOLDER_FILE) return false;
    if (this.given.get(directory)?.has(key) || this.foreign.get(directory)?.has(key)) return false;
    // Where letter case does not count, a new `Users` is the same file as the old `users` that is removed after it.
    // A directory cannot take the place of a file that is still there, nor a file that of a directory.
    const own = this.own.get(directory)?.get(key);
    return own === undefined || (own.name === name && own.isDirectory === isDirectory);
  }

  give(directory: string, name: string): void {
    const names = this.given.get(directory) ?? new Set();
    names.add(nameKey(name));
    this.given.set(directory, names);
  }
}

const nameIn = (path: string): string => path.slice(listedIn(path).length).split('/')[0];

/** Where every file goes. A file keeps its name, also one a person gave it, until its request gets another one. */
function choosePaths(target: Snapshot, disk: FolderContents, names: Names): Map<string, string> {
  const paths = new Map<string, string>();
  const children = childrenOf(target.items);

  function visit(parent: Parent, directory: string, depth: number): void {
    if (depth > MAX_FOLDER_DEPTH) {
      throw new Error(`Folders are in each other more than ${MAX_FOLDER_DEPTH} deep.`);
    }
    const siblings = (children.get(parent) ?? []).map(id => {
      const item = target.items.get(id) as JsonRecord;
      const isDirectory = item.kind === 'folder' || children.has(id);
      const old = disk.files.get(id);
      const wasDirectory = old?.path.endsWith(`/${FOLDER_FILE}`) === true;
      const isSameName = disk.snapshot.items.get(id)?.name === item.name;
      const oldName =
        old && isSameName && wasDirectory === isDirectory ? nameIn(old.path) : undefined;
      const stays = old !== undefined && listedIn(old.path) === directory;
      return { id, item, isDirectory, oldName, stays };
    });
    const chosen = new Map<string, string>();
    const choose = (id: string, name: string): void => {
      names.give(directory, name);
      chosen.set(id, name);
    };
    for (const { id, oldName, stays } of siblings) {
      if (stays && oldName !== undefined) choose(id, oldName);
    }
    for (const { id, item, isDirectory, oldName } of siblings) {
      if (chosen.has(id)) continue;
      const isFree = (name: string): boolean => names.isFree(directory, name, isDirectory);
      const stem = fileStem(typeof item.name === 'string' ? item.name : '');
      choose(
        id,
        oldName !== undefined && isFree(oldName)
          ? oldName
          : freeFileName(stem, isDirectory ? '' : FILE_EXTENSION, isFree)
      );
    }
    for (const { id, isDirectory } of siblings) {
      const path = directory + chosen.get(id);
      paths.set(id, isDirectory ? `${path}/${FOLDER_FILE}` : path);
      if (isDirectory) visit(id, `${path}/`, depth + 1);
    }
  }
  visit(undefined, '', 0);
  return paths;
}

function chooseOrder(
  target: Snapshot,
  disk: FolderContents,
  paths: ReadonlyMap<string, string>
): Map<string, number | undefined> {
  const positions = positionsIn(disk.snapshot);
  const orders = new Map<string, number | undefined>();
  for (const [parent, ids] of childrenOf(target.items)) {
    const assigned = assignOrder(
      ids.map(id => {
        const old = disk.snapshot.items.get(id);
        const isHere = old !== undefined && parentOf(old) === parent;
        const path = paths.get(id);
        return isHere
          ? { position: positions.get(id), order: disk.files.get(id)?.order, path }
          : { path };
      })
    );
    ids.forEach((id, at) => orders.set(id, assigned[at]));
  }
  return orders;
}

/** The files to write and to remove so that the folder holds `target`. `foreignPaths` are the files that stay as they are. */
export function planWrite(
  target: Snapshot,
  disk: FolderContents,
  foreignPaths: readonly string[]
): WritePlan {
  const names = new Names(disk.files.values(), [...foreignPaths, ...disk.others, COLLECTION_FILE]);
  const paths = choosePaths(target, disk, names);
  const orders = chooseOrder(target, disk, paths);
  const writes: FolderWrite[] = [];
  const changes: FolderChange[] = [];

  const oldHeader = disk.files.get(COLLECTION_KEY);
  if (!oldHeader || !isSameJson(disk.snapshot.header, target.header)) {
    writes.push({
      key: COLLECTION_KEY,
      path: COLLECTION_FILE,
      text: writeYaml({
        ...target.header,
        name: nameOf(target),
        type: COLLECTION_TYPE,
        version: COLLECTION_VERSION,
        layout: LAYOUT_VERSION
      })
    });
    changes.push({
      change: oldHeader ? 'changed' : 'added',
      label: labelOf(target, COLLECTION_KEY),
      file: COLLECTION_FILE
    });
  }
  for (const [id, item] of target.items) {
    const old = disk.files.get(id);
    const oldItem = disk.snapshot.items.get(id);
    const path = paths.get(id) as string;
    const order = orders.get(id);
    const record = withoutParent(item);
    const isSameItem = oldItem !== undefined && isSameJson(withoutParent(oldItem), record);
    const isSameOrder = old !== undefined && old.order === order;
    if (isSameItem && isSameOrder && old.path === path) continue;
    // A file that only has another place keeps what people wrote in it, comments too.
    const text =
      isSameItem && isSameOrder
        ? old.text
        : writeYaml(order === undefined ? record : { ...record, order });
    writes.push({ key: id, path, text });
    changes.push({
      change: !old ? 'added' : isSameItem ? 'moved' : 'changed',
      label: labelOf(target, id),
      file: path
    });
  }
  const used = new Set([COLLECTION_FILE, ...paths.values()]);
  const removals: string[] = [];
  for (const { path } of disk.files.values()) if (!used.has(path)) removals.push(path);
  for (const id of disk.snapshot.items.keys()) {
    if (target.items.has(id)) continue;
    const file = disk.files.get(id)?.path;
    changes.push({ change: 'removed', label: labelOf(disk.snapshot, id), file });
  }
  const plan = { writes, removals, changes };
  verify(plan, disk, target);
  return plan;
}

/** Reads back what the folder would hold. A text that YAML could not carry must not be found out by whoever reads it next. */
function verify({ writes, removals }: WritePlan, disk: FolderContents, target: Snapshot): void {
  if (writes.length === 0 && removals.length === 0) return;
  const gone = new Set(removals);
  const texts = new Map<string, string>();
  for (const { path, text } of disk.files.values()) if (!gone.has(path)) texts.set(path, text);
  for (const { path, text } of writes) texts.set(path, text);
  const read = readFolder([...texts].map(([path, text]) => ({ path, text })));
  if (!read.ok) {
    throw new Error(`This collection cannot be kept in a folder. ${read.problems[0]}`);
  }
  const { header, items } = read.contents.snapshot;
  const [ids, wanted] = [[...items.keys()], [...target.items.keys()]];
  const isSame =
    isSameJson(header, { ...target.header, name: nameOf(target) }) &&
    isSameJson(ids, wanted) &&
    wanted.every(id => isSameJson(items.get(id), target.items.get(id)));
  if (!isSame) {
    throw new Error('This collection holds something that cannot be kept in a folder of files.');
  }
}
