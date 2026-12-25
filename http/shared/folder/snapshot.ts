import { isRecord } from '@shared/utils/guards';
import {
  COLLECTION_TYPE,
  COLLECTION_VERSION,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import type { JsonRecord } from './yamlText';

/** Names the collection itself, beside the ids of its items. No id is empty. */
export const COLLECTION_KEY = '';

/**
 * A collection as its folder can hold it: plain records, without the paths of files on this device. `items` are in the
 * order of the tree, each after its parent, with their `parentId`.
 */
export interface Snapshot {
  /** The collection without its items: `name`, `variables`, `auth` and what this version does not know. */
  readonly header: JsonRecord;
  readonly items: ReadonlyMap<string, JsonRecord>;
}

export type Parent = string | undefined;

export const parentOf = (item: JsonRecord): Parent =>
  typeof item.parentId === 'string' ? item.parentId : undefined;

/** The ids of the items by parent, in order. */
export function childrenOf(items: Iterable<readonly [string, JsonRecord]>): Map<Parent, string[]> {
  const children = new Map<Parent, string[]>();
  for (const [id, item] of items) {
    const parent = parentOf(item);
    const siblings = children.get(parent);
    if (siblings) siblings.push(id);
    else children.set(parent, [id]);
  }
  return children;
}

type FilePart = (part: JsonRecord) => JsonRecord;

/** Changes each place of an item that has the path of a file to send. */
function mapFiles(item: JsonRecord, change: FilePart): JsonRecord {
  const { request } = item;
  if (item.kind !== 'request' || !isRecord(request) || !isRecord(request.body)) return item;
  const { body } = request;
  const withBody = (next: JsonRecord): JsonRecord => ({
    ...item,
    request: { ...request, body: next }
  });
  if (body.kind === 'file') return withBody(change(body));
  if (body.kind !== 'multipart' || !Array.isArray(body.parts)) return item;
  const parts = body.parts.map((part: unknown) =>
    isRecord(part) && part.kind === 'file' ? change(part) : part
  );
  return withBody({ ...body, parts });
}

/** Its fields that this layout has a meaning of its own for. No version of the format has them. */
const TAKEN = { header: ['name', 'layout'], item: ['order'] } as const;

function refuseTaken(record: JsonRecord, names: readonly string[]): void {
  const taken = names.find(name => Object.hasOwn(record, name));
  if (taken === undefined) return;
  throw new Error(
    `This collection has a field "${taken}" of a later version of Darang, which cannot be kept in a folder. Update Darang.`
  );
}

/** Reads a collection the way every collection is read, repairs included. */
export function snapshotOf(name: string, content: string): Snapshot {
  const parsed = parseCollection(content);
  if (!parsed.ok) {
    throw new Error(
      parsed.reason === 'newer-version'
        ? 'It was saved by a later version of Darang. Update Darang to use it.'
        : 'This does not hold a collection that can be read.'
    );
  }
  const json = JSON.parse(serializeCollection(parsed.collection)) as JsonRecord;
  const { type: _type, version: _version, items, ...header } = json;
  refuseTaken(header, TAKEN.header);
  const byId = new Map<string, JsonRecord>();
  for (const item of items as JsonRecord[]) {
    refuseTaken(item, TAKEN.item);
    byId.set(
      item.id as string,
      mapFiles(item, part => ({ ...part, path: '' }))
    );
  }
  const children = childrenOf(byId);
  const ordered = new Map<string, JsonRecord>();
  const pending = [...(children.get(undefined) ?? [])].reverse();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const item = byId.get(id);
    if (item) ordered.set(id, item);
    for (const child of [...(children.get(id) ?? [])].reverse()) pending.push(child);
  }
  return { header: { name: name.trim() || UNTITLED, ...header }, items: ordered };
}

export const emptySnapshot = (): Snapshot => ({ header: {}, items: new Map() });

/** What a collection without a name is called in its file, so that both sides have the same one. */
const UNTITLED = 'Untitled Collection';

export const nameOf = ({ header }: Snapshot): string =>
  typeof header.name === 'string' && header.name.trim() !== '' ? header.name : UNTITLED;

/** The text of the document. */
export function contentOf({ header, items }: Snapshot): string {
  const { name: _name, ...rest } = header;
  const variables = rest.variables ?? [];
  return JSON.stringify({
    ...rest,
    type: COLLECTION_TYPE,
    version: COLLECTION_VERSION,
    variables,
    items: [...items.values()]
  });
}

/** Gives the files to send the paths they have on this device, where `content` has the same request with the same file. */
export function withDevicePaths(snapshot: Snapshot, content: string): Snapshot {
  const parsed = parseCollection(content);
  if (!parsed.ok) return snapshot;
  const paths = new Map<string, string>();
  const keyOf = (itemId: string, partId = ''): string => JSON.stringify([itemId, partId]);
  for (const item of parsed.collection.items) {
    const body = item.kind === 'request' ? item.request.body : undefined;
    if (body?.kind === 'file') paths.set(keyOf(item.id), body.path);
    if (body?.kind !== 'multipart') continue;
    for (const part of body.parts) {
      if (part.kind === 'file') paths.set(keyOf(item.id, part.id), part.path);
    }
  }
  if (paths.size === 0) return snapshot;
  const items = [...snapshot.items].map(([id, item]) => {
    const filled = mapFiles(item, part => ({
      ...part,
      path: paths.get(keyOf(id, typeof part.id === 'string' ? part.id : '')) ?? ''
    }));
    return [id, filled] as const;
  });
  return { ...snapshot, items: new Map(items) };
}

/** An item by its names, from the top. */
export function labelOf({ items }: Snapshot, id: string): string {
  if (id === COLLECTION_KEY) return 'The collection itself';
  const names: string[] = [];
  for (let at = items.get(id); at; at = items.get(parentOf(at) ?? COLLECTION_KEY)) {
    names.unshift(typeof at.name === 'string' && at.name !== '' ? at.name : 'Untitled');
  }
  return names.join(' / ');
}
