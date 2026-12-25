import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpDocs,
  HttpField,
  HttpItem,
  HttpPart,
  HttpRequestSettings,
  HttpRequestTemplate
} from './collection.types';

type JsonRecord = Record<string, unknown>;

const UNTITLED = 'Untitled';

function readText(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined || value === null ? '' : JSON.stringify(value);
}

const readOptionalText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const readRecords = (value: unknown): JsonRecord[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/**
 * An id for every record: its own, or a new one where it has none or an earlier record has the same. New ids depend only
 * on the document, so two devices that repair the same document agree on them.
 */
export function assignIds(records: readonly JsonRecord[], prefix: string): string[] {
  const own = records.map(record => (typeof record.id === 'string' ? record.id : ''));
  const reserved = new Set(own);
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return own.map(id => {
    if (id !== '' && !used.has(id)) {
      used.add(id);
      return id;
    }
    const base = id === '' ? prefix : id;
    let suffix = nextSuffix.get(base) ?? 2;
    while (reserved.has(`${base}~${suffix}`) || used.has(`${base}~${suffix}`)) suffix++;
    nextSuffix.set(base, suffix + 1);
    const fresh = `${base}~${suffix}`;
    used.add(fresh);
    return fresh;
  });
}

export function readFields(value: unknown): HttpField[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'field');
  return records.map((record, index) => ({
    ...record,
    id: ids[index],
    name: readText(record.name),
    value: readText(record.value),
    enabled: record.enabled === false ? false : undefined,
    description: readOptionalText(record.description)
  }));
}

function readParts(value: unknown): HttpPart[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'part');
  return records.map((record, index): HttpPart => {
    const id = ids[index];
    const common = {
      ...record,
      id,
      name: readText(record.name),
      contentType: readOptionalText(record.contentType),
      enabled: record.enabled === false ? false : undefined
    };
    switch (record.kind) {
      case 'text':
        return { ...common, kind: 'text', value: readText(record.value) };
      case 'file':
        return { ...common, kind: 'file', path: readText(record.path) };
      default:
        return { kind: 'unsupported', id, original: record };
    }
  });
}

/** A merge can pair one device's `kind` with the other's fields, so each kind fills in what it lacks. */
function readBody(value: unknown): HttpBody | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.kind) {
    case 'json':
      return { ...value, kind: 'json', text: readText(value.text) };
    case 'text':
      return {
        ...value,
        kind: 'text',
        text: readText(value.text),
        contentType: readOptionalText(value.contentType)
      };
    case 'form':
      return { ...value, kind: 'form', fields: readFields(value.fields) };
    case 'multipart':
      return { ...value, kind: 'multipart', parts: readParts(value.parts) };
    case 'file':
      return {
        ...value,
        kind: 'file',
        path: readText(value.path),
        contentType: readOptionalText(value.contentType)
      };
    default:
      return { kind: 'unsupported', original: value };
  }
}

export function readAuth(value: unknown): HttpAuth | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.kind) {
    case 'none':
    case 'inherit':
      return { ...value, kind: value.kind };
    case 'basic':
      return {
        ...value,
        kind: 'basic',
        username: readText(value.username),
        password: readText(value.password)
      };
    case 'bearer':
      return { ...value, kind: 'bearer', token: readText(value.token) };
    case 'api-key':
      if (value.placement !== 'header' && value.placement !== 'query') break;
      return {
        ...value,
        kind: 'api-key',
        placement: value.placement,
        name: readText(value.name),
        value: readText(value.value)
      };
    case 'oauth2':
      if (value.grant !== 'authorization-code' && value.grant !== 'client-credentials') break;
      return {
        ...value,
        kind: 'oauth2',
        grant: value.grant,
        authorizationUrl: readText(value.authorizationUrl),
        tokenUrl: readText(value.tokenUrl),
        clientId: readText(value.clientId),
        clientSecret: readText(value.clientSecret),
        scope: readText(value.scope),
        clientAuthentication:
          value.clientAuthentication === 'body' || value.clientAuthentication === 'header'
            ? value.clientAuthentication
            : undefined,
        redirectUrl: readOptionalText(value.redirectUrl)
      };
  }
  return { kind: 'unsupported', original: value };
}

function readSettings(value: unknown): HttpRequestSettings | undefined {
  if (!isRecord(value)) return undefined;
  const { timeoutMs, followRedirects } = value;
  return {
    ...value,
    timeoutMs:
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : undefined,
    followRedirects: typeof followRedirects === 'boolean' ? followRedirects : undefined
  };
}

function readRequest(value: unknown): HttpRequestTemplate {
  const record = isRecord(value) ? value : {};
  return {
    ...record,
    method: readText(record.method).trim() || 'GET',
    url: readText(record.url),
    params: readFields(record.params),
    headers: readFields(record.headers),
    body: readBody(record.body),
    auth: readAuth(record.auth),
    settings: readSettings(record.settings)
  };
}

const readDocs = (value: unknown): HttpDocs | undefined =>
  isRecord(value) ? { ...value, markdown: readText(value.markdown) } : undefined;

/** Every item with an id of its own. `parentId` is taken as written; `repairParents` checks it. */
export function readItems(value: unknown): HttpItem[] {
  const records = readRecords(value);
  const ids = assignIds(records, 'item');
  return records.map((record, index): HttpItem => {
    const common = {
      id: ids[index],
      parentId: readOptionalText(record.parentId) || undefined,
      name: readText(record.name) || UNTITLED
    };
    switch (record.kind) {
      case 'folder':
        return {
          ...record,
          ...common,
          kind: 'folder',
          auth: readAuth(record.auth),
          docs: readDocs(record.docs)
        };
      case 'request':
        return {
          ...record,
          ...common,
          kind: 'request',
          request: readRequest(record.request),
          docs: readDocs(record.docs)
        };
      default:
        return { ...common, kind: 'unsupported', original: record };
    }
  });
}

/** The ids of the items whose chain of parents comes back to them. */
function itemsInLoops(parentOf: ReadonlyMap<string, string | undefined>): Set<string> {
  const looping = new Set<string>();
  const settled = new Set<string>();
  for (const start of parentOf.keys()) {
    const trail: string[] = [];
    const onTrail = new Set<string>();
    let id: string | undefined = start;
    while (id !== undefined && !settled.has(id) && !onTrail.has(id)) {
      trail.push(id);
      onTrail.add(id);
      id = parentOf.get(id);
    }
    if (id !== undefined && onTrail.has(id)) {
      for (const member of trail.slice(trail.indexOf(id))) looping.add(member);
    }
    for (const member of trail) settled.add(member);
  }
  return looping;
}

/**
 * Puts at the top level each item whose parent is gone, is a request, or is in a loop with it. Every member of a loop
 * moves, so the result does not depend on the order of the items. What hangs below a loop stays where it is.
 */
export function repairParents(items: readonly HttpItem[]): HttpItem[] {
  // An unsupported item may be a later version's container: moving its children would undo that version's work.
  const containers = new Set(items.filter(item => item.kind !== 'request').map(item => item.id));
  const parentOf = new Map(
    items.map(item => [
      item.id,
      item.parentId !== undefined && containers.has(item.parentId) ? item.parentId : undefined
    ])
  );
  const looping = itemsInLoops(parentOf);
  return items.map(item => {
    const parentId = looping.has(item.id) ? undefined : parentOf.get(item.id);
    return parentId === item.parentId ? item : { ...item, parentId };
  });
}
