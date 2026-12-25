import { isRecord } from '@shared/utils/guards';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { HttpCollection } from './collection.types';
import { readAuth, readFields, readItems, repairParents } from './collectionReader';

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
      isRepaired: boolean;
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
    isRepaired: !isSameJson(json, JSON.parse(serializeCollection(collection)))
  };
}

function isSameJson(a: unknown, b: unknown): boolean {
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

/** The text to save. What this version could not read goes back as it was. */
export function serializeCollection(collection: HttpCollection): string {
  return JSON.stringify(collection, (_key, value: unknown) => {
    if (!isRecord(value) || value.kind !== 'unsupported' || !isRecord(value.original)) return value;
    const restored: Record<string, unknown> = { ...value.original };
    // Items and parts can be given a new id, and an item can be moved.
    if ('id' in value) restored.id = value.id;
    if ('parentId' in value) restored.parentId = value.parentId;
    return restored;
  });
}

export interface CollectionSize {
  bytes: number;
  state: 'ok' | 'near-limit' | 'too-large';
}

export function collectionSize(text: string): CollectionSize {
  const bytes = utf8ByteLength(text);
  if (bytes > COLLECTION_MAX_BYTES) return { bytes, state: 'too-large' };
  return { bytes, state: bytes >= COLLECTION_WARN_BYTES ? 'near-limit' : 'ok' };
}
