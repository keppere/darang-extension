import { isRecord } from '@shared/utils/guards';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { HttpAuth, HttpBody, HttpCollection, HttpItem, Unsupported } from './collection.types';
import { readAuth, readItems, repairParents } from './collectionReader';
import { readFields } from './fieldReader';

export const COLLECTION_TYPE = 'http-collection';
export const COLLECTION_VERSION = 1;

/** The largest document sync accepts: the server's row limit is 2 MB, and the rest of the row needs room. */
export const COLLECTION_MAX_BYTES = 1_800_000;
/** Where the editor starts to warn. */
export const COLLECTION_WARN_BYTES = COLLECTION_MAX_BYTES * 0.8;

export type ParsedCollection =
  | {
      ok: true;
      collection: HttpCollection;
      /** The text did not hold exactly this collection: something was repaired, so saving it changes the document. */
      readonly isRepaired: boolean;
    }
  | { ok: false; reason: 'not-json' | 'not-a-collection' | 'newer-version' };

export function emptyCollection(): HttpCollection {
  return { type: COLLECTION_TYPE, version: COLLECTION_VERSION, variables: [], items: [] };
}

/** `undefined` for text that is not JSON; no JSON text reads as `undefined`. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Reads a saved collection, repairing what a merge or a hand edit can break. Nothing is dropped except list entries that
 * are not objects. A document of a later version is refused, since saving it here could damage it.
 */
export function parseCollection(text: string): ParsedCollection {
  const json = parseJson(text);
  if (json === undefined) return { ok: false, reason: 'not-json' };
  if (!isRecord(json) || json.type !== COLLECTION_TYPE || typeof json.version !== 'number') {
    return { ok: false, reason: 'not-a-collection' };
  }
  if (json.version > COLLECTION_VERSION) return { ok: false, reason: 'newer-version' };
  if (json.version !== COLLECTION_VERSION) return { ok: false, reason: 'not-a-collection' };
  const collection: HttpCollection = {
    ...json,
    type: COLLECTION_TYPE,
    version: COLLECTION_VERSION,
    variables: readFields(json.variables),
    auth: readAuth(json.auth),
    items: repairParents(readItems(json.items))
  };
  return {
    ok: true,
    collection,
    // Only when asked: for a large collection it takes longer than the reading itself.
    get isRepaired() {
      return !isSameJson(json, JSON.parse(serializeCollection(collection)));
    }
  };
}

/** Whatever the order of the keys. */
export function isSameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => isSameJson(value, b[index]))
    );
  }
  if (isRecord(a)) {
    const keys = Object.keys(a);
    return (
      isRecord(b) &&
      keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && isSameJson(a[key], b[key]))
    );
  }
  return a === b;
}

/** Same name and same content, whatever the order of the keys. */
export function areCollectionsEquivalent(
  a: { name: string; content: string },
  b: { name: string; content: string }
): boolean {
  if (a.name !== b.name) return false;
  if (a.content === b.content) return true;
  const [left, right] = [parseJson(a.content), parseJson(b.content)];
  return left !== undefined && right !== undefined && isSameJson(left, right);
}

const isUnsupported = <T extends { kind: string }>(entry: T | Unsupported): entry is Unsupported =>
  entry.kind === 'unsupported';

const restoreAuth = (auth: HttpAuth | undefined): unknown =>
  auth?.kind === 'unsupported' ? auth.original : auth;

/** An entry of a list. It can have been given a new id. */
const restoreEntry = <T extends { id: string; kind: string }>(
  entry: T | (Unsupported & { id: string })
): unknown => (isUnsupported(entry) ? { ...entry.original, id: entry.id } : entry);

function restoreBody(body: HttpBody | undefined): unknown {
  if (body?.kind === 'unsupported') return body.original;
  if (body?.kind !== 'multipart') return body;
  return { ...body, parts: body.parts.map(restoreEntry) };
}

function restoreItem(item: HttpItem): unknown {
  switch (item.kind) {
    case 'folder':
      return { ...item, auth: restoreAuth(item.auth) };
    case 'request': {
      const { request } = item;
      return {
        ...item,
        checks: item.checks?.map(restoreEntry),
        captures: item.captures?.map(restoreEntry),
        request: { ...request, auth: restoreAuth(request.auth), body: restoreBody(request.body) }
      };
    }
    case 'unsupported':
      // It can have been given a new id, or been moved.
      return { ...item.original, id: item.id, parentId: item.parentId };
    default:
      return item satisfies never;
  }
}

/**
 * The text to save. What this version could not read goes back as it was, from the places where the reader wraps it:
 * anywhere else, an object that looks like a wrapper is someone's data.
 */
export function serializeCollection(collection: HttpCollection): string {
  return JSON.stringify({
    ...collection,
    auth: restoreAuth(collection.auth),
    items: collection.items.map(restoreItem)
  });
}

export interface CollectionSize {
  state: 'ok' | 'near-limit' | 'too-large';
}

export function collectionSize(text: string): CollectionSize {
  // No text has fewer bytes than characters, and encoding a large one holds up the window.
  if (text.length > COLLECTION_MAX_BYTES) return { state: 'too-large' };
  const bytes = utf8ByteLength(text);
  if (bytes > COLLECTION_MAX_BYTES) return { state: 'too-large' };
  return { state: bytes >= COLLECTION_WARN_BYTES ? 'near-limit' : 'ok' };
}
