import { isRecord } from '@shared/utils/guards';
import { isSameJson } from '@ext/http/shared/collectionDocument';
import type { FolderChoices, FolderConflict, FolderSide } from './folder.types';
import {
  childrenOf,
  COLLECTION_KEY,
  contentOf,
  labelOf,
  nameOf,
  snapshotOf,
  type Snapshot
} from './snapshot';
import type { JsonRecord } from './yamlText';

/**
 * Brings together what changed in Darang and in the folder since `base`, the last state both had. The documents' own
 * merge is not used: it runs in main without showing its result, lets chance decide between two edits of one value, and
 * drops an edit of what the other side deleted. Here each of those is a conflict the user decides.
 */
export interface MergedSnapshots {
  snapshot: Snapshot;
  conflicts: FolderConflict[];
  /** Folders whose order both sides changed. Darang's is kept. */
  reordered: string[];
}

interface Sides<T> {
  base: T;
  darang: T;
  folder: T;
}

const same = (a: unknown, b: unknown): boolean =>
  a === undefined || b === undefined ? a === b : isSameJson(a, b);

/** A file can have a key such as `toString`, which every object has something under. */
const own = (record: JsonRecord, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

type Entry = JsonRecord & { id: string };

const isEntryList = (value: unknown): value is Entry[] =>
  Array.isArray(value) &&
  value.every(entry => isRecord(entry) && typeof entry.id === 'string') &&
  new Set(value.map((entry: Entry) => entry.id)).size === value.length;

/** Whether the entries that `base` and `list` share are in another order. */
function isReordered(base: readonly string[], list: readonly string[]): boolean {
  const [inBase, inList] = [new Set(base), new Set(list)];
  const shared = list.filter(id => inBase.has(id));
  return base.filter(id => inList.has(id)).some((id, at) => id !== shared[at]);
}

/** The ids of `kept` in the order of the side that changed it. What only the other side has follows its neighbour there. */
function mergeOrder(
  { base, darang, folder }: Sides<readonly string[]>,
  kept: ReadonlySet<string>
): string[] {
  const [first, second] =
    isReordered(base, darang) || !isReordered(base, folder) ? [darang, folder] : [folder, darang];
  const inFirst = new Set(first);
  const following = new Map<string | undefined, string[]>();
  let neighbour: string | undefined;
  for (const id of second) {
    if (inFirst.has(id)) {
      neighbour = id;
      continue;
    }
    const others = following.get(neighbour);
    if (others) others.push(id);
    else following.set(neighbour, [id]);
  }
  return [undefined, ...first]
    .flatMap(id => [...(id === undefined ? [] : [id]), ...(following.get(id) ?? [])])
    .filter(id => kept.has(id));
}

/** Merges one item. Where both sides changed the same value, `prefer` decides and the place is noted. */
class ItemMerge {
  readonly places: string[] = [];

  constructor(private readonly prefer: FolderSide) {}

  private conflict<T>(sides: Sides<T>, path: string): T {
    this.places.push(path);
    return sides[this.prefer];
  }

  value(sides: Sides<unknown>, path: string): unknown {
    const { base, darang, folder } = sides;
    if (same(darang, folder) || same(base, folder)) return darang;
    if (same(base, darang)) return folder;
    if (isRecord(darang) && isRecord(folder)) {
      const start = isRecord(base) ? base : {};
      // The fields of one kind say nothing in another.
      const isOneKind =
        darang.kind === folder.kind && (!isRecord(base) || base.kind === darang.kind);
      if (isOneKind) return this.record({ base: start, darang, folder }, path);
    }
    if (isEntryList(darang) && isEntryList(folder)) {
      return this.list({ base: isEntryList(base) ? base : [], darang, folder }, path);
    }
    return this.conflict(sides, path);
  }

  record({ base, darang, folder }: Sides<JsonRecord>, path = ''): JsonRecord {
    const merged: JsonRecord = {};
    for (const key of new Set([...Object.keys(darang), ...Object.keys(folder)])) {
      const value = this.value(
        { base: own(base, key), darang: own(darang, key), folder: own(folder, key) },
        path === '' ? key : `${path}.${key}`
      );
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }

  private list({ base, darang, folder }: Sides<Entry[]>, path: string): Entry[] {
    const byId = (entries: Entry[]) => new Map(entries.map(entry => [entry.id, entry]));
    const [inBase, inDarang, inFolder] = [base, darang, folder].map(byId);
    const kept = new Map<string, Entry>();
    for (const id of new Set([...inDarang.keys(), ...inFolder.keys()])) {
      const sides = { base: inBase.get(id), darang: inDarang.get(id), folder: inFolder.get(id) };
      const entry = this.value(sides, path) as Entry | undefined;
      if (entry) kept.set(id, entry);
    }
    const ids = (entries: Entry[]) => entries.map(({ id }) => id);
    const order = { base: ids(base), darang: ids(darang), folder: ids(folder) };
    return mergeOrder(order, new Set(kept.keys())).flatMap(id => kept.get(id) ?? []);
  }
}

function mergeItems(
  sides: Sides<Snapshot>,
  choices: FolderChoices,
  conflicts: FolderConflict[]
): Map<string, JsonRecord> {
  const { base, darang, folder } = sides;
  const kept = new Map<string, JsonRecord>();
  for (const id of new Set([...darang.items.keys(), ...folder.items.keys()])) {
    const item = {
      base: base.items.get(id),
      darang: darang.items.get(id),
      folder: folder.items.get(id)
    };
    const choice = Object.hasOwn(choices, id) ? choices[id] : undefined;
    const merge = new ItemMerge(choice ?? 'darang');
    const merged = merge.value(item, '') as JsonRecord | undefined;
    if (merged) kept.set(id, merged);
    if (merge.places.length === 0) continue;
    const isInBoth = item.darang && item.folder;
    conflicts.push({
      key: id,
      label: labelOf(item.darang ? darang : folder, id),
      kind: isInBoth ? 'changed' : item.darang ? 'deleted-in-folder' : 'deleted-in-darang',
      places: isInBoth ? [...new Set(merge.places)].filter(place => place !== '') : [],
      choice
    });
  }
  return kept;
}

export function mergeSnapshots(sides: Sides<Snapshot>, choices: FolderChoices): MergedSnapshots {
  const { base, darang, folder } = sides;
  const conflicts: FolderConflict[] = [];
  const choice = Object.hasOwn(choices, COLLECTION_KEY) ? choices[COLLECTION_KEY] : undefined;
  const headerMerge = new ItemMerge(choice ?? 'darang');
  const header = headerMerge.value(
    { base: base.header, darang: darang.header, folder: folder.header },
    ''
  ) as JsonRecord;
  if (headerMerge.places.length > 0) {
    conflicts.push({
      key: COLLECTION_KEY,
      label: labelOf(darang, COLLECTION_KEY),
      kind: 'changed',
      places: [...new Set(headerMerge.places)],
      choice
    });
  }
  const kept = mergeItems(sides, choices, conflicts);

  const reordered: string[] = [];
  const [inBase, inDarang, inFolder] = [base, darang, folder].map(({ items }) => childrenOf(items));
  const items = new Map<string, JsonRecord>();
  for (const [parent, ids] of childrenOf(kept)) {
    const order = {
      base: inBase.get(parent) ?? [],
      darang: inDarang.get(parent) ?? [],
      folder: inFolder.get(parent) ?? []
    };
    const isOnBothSides =
      isReordered(order.base, order.darang) &&
      isReordered(order.base, order.folder) &&
      isReordered(order.darang, order.folder);
    if (isOnBothSides) {
      reordered.push(labelOf(darang, parent ?? COLLECTION_KEY));
    }
    for (const id of mergeOrder(order, new Set(ids))) {
      const item = kept.get(id);
      if (item) items.set(id, item);
    }
  }
  const merged: Snapshot = { header, items };
  // A folder that one side deleted can be the parent of what the other side added: read like any collection, it is repaired.
  return { snapshot: snapshotOf(nameOf(merged), contentOf(merged)), conflicts, reordered };
}
