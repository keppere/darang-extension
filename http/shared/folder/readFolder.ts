import { isRecord } from '@shared/utils/guards';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_ITEMS } from '@ext/http/shared/transfer/bounds';
import { COLLECTION_FILE, FOLDER_FILE } from './fileNames';
import { readOrder } from './order';
import { childrenOf, COLLECTION_KEY, snapshotOf, type Parent, type Snapshot } from './snapshot';
import { readYaml, type JsonRecord } from './yamlText';

/** Of the files themselves. A folder of a later layout is refused, since a write here could damage it. */
export const LAYOUT_VERSION = 1;

/** A text file by its path in the folder, with `/` between the names on every system. */
export interface FolderText {
  readonly path: string;
  readonly text: string;
}

export interface ItemFile extends FolderText {
  readonly order?: number;
}

/** A folder as it is on disk. */
export interface FolderContents {
  readonly snapshot: Snapshot;
  /** The files that belong to the collection, by the id of their item, or `COLLECTION_KEY`. */
  readonly files: ReadonlyMap<string, ItemFile>;
  /** YAML files that are something else. */
  readonly others: readonly string[];
}

export type ReadFolder = { ok: true; contents: FolderContents } | { ok: false; problems: string[] };

const LISTS = new Set([
  'params',
  'headers',
  'checks',
  'captures',
  'examples',
  'variables',
  'values',
  'fields',
  'parts'
]);
const RECORDS = new Set([
  'request',
  'body',
  'auth',
  'docs',
  'environment',
  'settings',
  'scripts',
  'before',
  'after'
]);
/** Kinds that have such fields. What a kind of a later version holds is not known. */
const KNOWN_KINDS = new Set<unknown>(['json', 'text', 'form', 'multipart', 'file', 'jwt']);
const NUMBERS = new Set(['timeoutMs', 'lifetimeSeconds', 'status']);

/**
 * What the collection's reader would leave out or repair without a word. A document can be damaged by a merge, and is
 * repaired; a file was written by a person, who can put it right.
 */
function shapeProblem(record: JsonRecord, listName?: string): string | undefined {
  for (const [key, value] of Object.entries(record)) {
    if (value === null) continue;
    // That of an example is the text of a reply, and not a body to send.
    if (listName === 'examples' && key === 'body') {
      if (typeof value !== 'string') return '"body" of an example has to be a text';
      continue;
    }
    if (RECORDS.has(key) && !isRecord(value)) return `"${key}" has to hold names and values`;
    if (NUMBERS.has(key) && typeof value !== 'number') return `"${key}" has to be a number`;
    if (LISTS.has(key)) {
      if (!Array.isArray(value) || !value.every(isRecord)) return `"${key}" has to be a list`;
      const ids = new Set<unknown>();
      for (const { id } of value) {
        if (id !== undefined && ids.has(id))
          return `two entries of "${key}" have the id "${String(id)}"`;
        ids.add(id);
      }
    }
    if (!LISTS.has(key) && !RECORDS.has(key)) continue;
    const entries = Array.isArray(value) ? value.filter(isRecord) : isRecord(value) ? [value] : [];
    for (const entry of entries) {
      if (entry.kind !== undefined && !KNOWN_KINDS.has(entry.kind)) continue;
      const problem = shapeProblem(entry, key);
      if (problem) return problem;
    }
  }
  return undefined;
}

export const directoryOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
const isFolderFile = (path: string): boolean => path.endsWith(`/${FOLDER_FILE}`);

/** The directory an item is listed in. That of a folder's own file is the one above the folder. */
export const listedIn = (path: string): string =>
  isFolderFile(path) ? directoryOf(directoryOf(path).slice(0, -1)) : directoryOf(path);

interface ReadItem extends ItemFile {
  readonly id: string;
  readonly record: JsonRecord;
}

function headerProblem({ type, version, layout }: JsonRecord): string | undefined {
  if (type !== COLLECTION_TYPE) return 'does not say it is a collection';
  const isLater = (value: unknown, known: number) => typeof value === 'number' && value > known;
  if (isLater(version, COLLECTION_VERSION) || isLater(layout, LAYOUT_VERSION)) {
    return 'was written by a later version of Darang. Update Darang to use it';
  }
  if (version !== COLLECTION_VERSION || layout !== LAYOUT_VERSION) {
    return 'does not say which version of the format it has';
  }
  return undefined;
}

function itemProblem(path: string, { kind, id, ...record }: JsonRecord): string | undefined {
  if (typeof kind !== 'string' || kind === '') return 'has no "kind"';
  if (typeof id === 'number') return '"id" has to be a text. Put it in quotes';
  if (typeof id !== 'string' || id === '') {
    return 'has no "id". Add a line such as "id: my-request", with a text that no other file here has';
  }
  if (isFolderFile(path) && kind === 'request') return 'holds a request, and has to hold a folder';
  // An item of an unknown kind has a shape that is not known either.
  return kind === 'folder' || kind === 'request' ? shapeProblem(record) : undefined;
}

/** By number, then those that have none by name. */
function inOrder(a: ReadItem, b: ReadItem): number {
  if (a.order !== undefined && b.order !== undefined) {
    return a.order - b.order || (a.id < b.id ? -1 : 1);
  }
  if (a.order !== undefined || b.order !== undefined) return a.order === undefined ? 1 : -1;
  return a.path < b.path ? -1 : 1;
}

/** The collection that the YAML files of a folder make up, or everything that is wrong with them. */
export function readFolder(texts: readonly FolderText[]): ReadFolder {
  const problems: string[] = [];
  const others: string[] = [];
  const items = new Map<string, ReadItem>();
  let header: (FolderText & { record: JsonRecord }) | undefined;
  const isThere = texts.some(({ path }) => path === COLLECTION_FILE);
  for (const { path, text } of texts) {
    const read = readYaml(text);
    if (!read.ok) {
      problems.push(`${path} ${read.problem}.`);
      continue;
    }
    const { record } = read;
    const isHeader = path === COLLECTION_FILE;
    // Something else that is written in YAML. An item without one of the two is a damaged item.
    if (!isHeader && !isFolderFile(path) && record.kind === undefined && record.id === undefined) {
      others.push(path);
      continue;
    }
    const problem = isHeader
      ? (headerProblem(record) ?? shapeProblem(record))
      : itemProblem(path, record);
    if (problem) {
      problems.push(`${path}: ${problem}.`);
      continue;
    }
    if (isHeader) {
      header = { path, text, record };
      continue;
    }
    const id = record.id as string;
    const twin = items.get(id);
    if (twin) {
      problems.push(`${twin.path} and ${path} have the same id. Give one of them another.`);
      continue;
    }
    items.set(id, { id, path, text, record, order: readOrder(record.order) });
  }
  if (!isThere) problems.push(`${COLLECTION_FILE} is missing.`);
  if (items.size > MAX_IMPORT_ITEMS) problems.push(`It holds more than ${MAX_IMPORT_ITEMS} items.`);
  if (!header || problems.length > 0) return { ok: false, problems };

  const folders = new Map<string, string>();
  for (const { path, id } of items.values()) {
    if (isFolderFile(path)) folders.set(directoryOf(path), id);
  }
  const listed = [...items.values()].sort(inOrder).map(({ path, record, id }) => {
    const { order: _order, parentId: _parentId, ...item } = record;
    const parentId: Parent = folders.get(listedIn(path));
    return [id, parentId === undefined ? item : { ...item, parentId }] as const;
  });
  const { layout: _layout, name, ...rest } = header.record;
  return {
    ok: true,
    contents: {
      snapshot: snapshotOf(
        typeof name === 'string' || typeof name === 'number' ? String(name) : '',
        JSON.stringify({ ...rest, items: listed.map(([, item]) => item) })
      ),
      files: new Map<string, ItemFile>([[COLLECTION_KEY, header], ...items]),
      others
    }
  };
}

/** Where each file is among its neighbours, by the id of its item. */
export function positionsIn({ items }: Snapshot): Map<string, number> {
  return new Map(
    [...childrenOf(items).values()].flatMap(ids =>
      ids.map((id, position) => [id, position] as const)
    )
  );
}
