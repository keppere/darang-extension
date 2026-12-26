import { scriptTextsOf } from '@ext/http/shared/scripts/scriptTexts';
import type {
  HttpAuth,
  HttpBody,
  HttpCollection,
  HttpExample,
  HttpField,
  HttpFolder,
  HttpItem,
  HttpPart,
  HttpRequestItem
} from '@ext/http/shared/collection.types';
import { MAX_IMPORT_DEPTH } from './bounds';
import { importedScriptsOf } from './importedScripts';
import type { CollectionExportResult, ExportNote } from './importResult';
import { encodeTemplateQueryPart, splitUrlQueryAndFragment } from './textHelpers';
import { writeSigningAuth } from './signingAuthJson';

const COLLECTION_SCHEMA_V21 = 'https://schema.darang.app/collection/v2.1.0/collection.json';

const CONTENT_TYPE_TO_LANG: Record<string, string> = {
  'application/xml': 'xml',
  'text/html': 'html',
  'application/javascript': 'javascript',
  'text/plain': 'text'
};

interface ExportKv {
  key: string;
  value: string;
  disabled?: boolean;
  description?: string;
}

interface ExportEvent {
  listen: string;
  script: { type: 'text/javascript'; exec: string[] };
}

type ExportFolderNode = Record<string, unknown> & { item: unknown[] };

function exportKv(fields: readonly HttpField[]): ExportKv[] {
  return fields.map(field => ({
    key: field.name,
    value: field.value,
    ...(field.enabled === false ? { disabled: true } : {}),
    ...(field.description !== undefined ? { description: field.description } : {})
  }));
}

function exportAuth(auth: HttpAuth | undefined): Record<string, unknown> | undefined {
  if (!auth || auth.kind === 'inherit') return undefined;
  switch (auth.kind) {
    case 'none':
      return { type: 'noauth' };
    case 'basic':
      return {
        type: 'basic',
        basic: [
          { key: 'username', value: auth.username, type: 'string' },
          { key: 'password', value: auth.password, type: 'string' }
        ]
      };
    case 'bearer':
      return {
        type: 'bearer',
        bearer: [{ key: 'token', value: auth.token, type: 'string' }]
      };
    case 'api-key':
      return {
        type: 'apikey',
        apikey: [
          { key: 'key', value: auth.name, type: 'string' },
          { key: 'value', value: auth.value, type: 'string' },
          { key: 'in', value: auth.placement, type: 'string' }
        ]
      };
    case 'oauth2':
      return {
        type: 'oauth2',
        oauth2: [
          {
            key: 'grant_type',
            value:
              auth.grant === 'client-credentials' ? 'client_credentials' : 'authorization_code',
            type: 'string'
          },
          { key: 'authUrl', value: auth.authorizationUrl, type: 'string' },
          { key: 'accessTokenUrl', value: auth.tokenUrl, type: 'string' },
          { key: 'clientId', value: auth.clientId, type: 'string' },
          { key: 'clientSecret', value: auth.clientSecret, type: 'string' },
          { key: 'scope', value: auth.scope, type: 'string' },
          ...(auth.clientAuthentication !== undefined
            ? [{ key: 'client_authentication', value: auth.clientAuthentication, type: 'string' }]
            : []),
          ...(auth.redirectUrl
            ? [{ key: 'redirect_uri', value: auth.redirectUrl, type: 'string' }]
            : [])
        ]
      };
    case 'digest':
    case 'jwt':
    case 'aws':
    case 'oauth1':
    case 'ntlm':
      return writeSigningAuth(auth);
    case 'unsupported':
      return auth.original;
    default:
      return auth satisfies never;
  }
}

function exportPart(part: HttpPart): Record<string, unknown> {
  switch (part.kind) {
    case 'text':
      return {
        key: part.name,
        value: part.value,
        type: 'text',
        ...(part.contentType !== undefined ? { contentType: part.contentType } : {}),
        ...(part.enabled === false ? { disabled: true } : {})
      };
    case 'file':
      // Local file paths are omitted on export so machine paths do not leave the device.
      return {
        key: part.name,
        type: 'file',
        src: '',
        ...(part.contentType !== undefined ? { contentType: part.contentType } : {}),
        ...(part.enabled === false ? { disabled: true } : {})
      };
    case 'unsupported':
      return part.original;
    default:
      return part satisfies never;
  }
}

function exportBody(body: HttpBody | undefined): Record<string, unknown> | undefined {
  if (!body) return undefined;
  switch (body.kind) {
    case 'json':
      return { mode: 'raw', raw: body.text, options: { raw: { language: 'json' } } };
    case 'text': {
      if (body.contentType === undefined) return { mode: 'raw', raw: body.text };
      const lower = body.contentType.toLowerCase();
      if (Object.hasOwn(CONTENT_TYPE_TO_LANG, lower)) {
        return {
          mode: 'raw',
          raw: body.text,
          options: { raw: { language: CONTENT_TYPE_TO_LANG[lower] } }
        };
      }
      return {
        mode: 'raw',
        raw: body.text,
        options: { raw: { language: 'text', contentType: body.contentType } }
      };
    }
    case 'form':
      return { mode: 'urlencoded', urlencoded: exportKv(body.fields) };
    case 'multipart':
      return { mode: 'formdata', formdata: body.parts.map(exportPart) };
    case 'file':
      return {
        mode: 'file',
        file: { src: '' },
        ...(body.contentType !== undefined
          ? { options: { file: { contentType: body.contentType } } }
          : {})
      };
    case 'unsupported':
      return body.original;
    default:
      return body satisfies never;
  }
}

function readImportedScripts(source: unknown): ExportEvent[] | undefined {
  const events = importedScriptsOf(source).map(({ listen, text }): ExportEvent => ({
    listen,
    script: { type: 'text/javascript', exec: text.split('\n') }
  }));
  return events.length > 0 ? events : undefined;
}

function exportUrl(url: string, params: readonly HttpField[]): Record<string, unknown> {
  const { beforeQuery, query, fragment } = splitUrlQueryAndFragment(url);
  if (params.length === 0) {
    return query !== undefined ? { raw: url, query: [] } : { raw: url };
  }
  const enabledQuery = params
    .filter(p => p.enabled !== false)
    .map(p => `${encodeTemplateQueryPart(p.name)}=${encodeTemplateQueryPart(p.value)}`)
    .join('&');
  if (enabledQuery === '') {
    return { raw: url, query: exportKv(params) };
  }
  const combined =
    query === undefined ? enabledQuery : query === '' ? enabledQuery : `${query}&${enabledQuery}`;
  return { raw: `${beforeQuery}?${combined}${fragment}`, query: exportKv(params) };
}

const exportExample = (example: HttpExample): Record<string, unknown> => ({
  name: example.name,
  status: example.statusText,
  code: example.status,
  header: exportKv(example.headers),
  cookie: [],
  body: example.body ?? null
});

function exportRequestItem(item: HttpRequestItem): Record<string, unknown> {
  const { request } = item;
  const auth = exportAuth(request.auth);
  const body = exportBody(request.body);
  const events = readImportedScripts(item);
  return {
    name: item.name,
    ...(events ? { event: events } : {}),
    request: {
      method: request.method,
      header: exportKv(request.headers),
      url: exportUrl(request.url, request.params),
      ...(body ? { body } : {}),
      ...(auth ? { auth } : {}),
      ...(item.docs ? { description: item.docs.markdown } : {})
    },
    ...(item.examples?.length ? { response: item.examples.map(exportExample) } : {})
  };
}

function exportFolderNode(folder: HttpFolder): ExportFolderNode {
  const auth = exportAuth(folder.auth);
  const events = readImportedScripts(folder);
  return {
    name: folder.name,
    ...(folder.docs ? { description: folder.docs.markdown } : {}),
    ...(auth ? { auth } : {}),
    ...(events ? { event: events } : {}),
    item: []
  };
}

/**
 * Breaks folder cycles in linear time by cutting only the edge that closes each cycle, leaving
 * the rest of the chain intact.
 */
function breakFolderCycles(
  parentById: ReadonlyMap<string, string | undefined>
): Map<string, string | undefined> {
  const effective = new Map(parentById);
  const state = new Map<string, 1 | 2>();

  for (const start of effective.keys()) {
    if (state.has(start)) continue;
    const trail: string[] = [];
    let current: string | undefined = start;
    while (current !== undefined) {
      const mark = state.get(current);
      if (mark === 2) break;
      state.set(current, 1);
      trail.push(current);
      const next = effective.get(current);
      if (next !== undefined && state.get(next) === 1) {
        effective.set(current, undefined);
        break;
      }
      current = next;
    }
    for (const id of trail) state.set(id, 2);
  }
  return effective;
}

/** Computes each folder's depth and the ancestor at `MAX_IMPORT_DEPTH` for flattening deep chains. */
function computeFolderPlacement(parentById: ReadonlyMap<string, string | undefined>): {
  depthOf: Map<string, number>;
  capAncestorOf: Map<string, string>;
} {
  const depthOf = new Map<string, number>();
  const capAncestorOf = new Map<string, string>();

  for (const start of parentById.keys()) {
    if (depthOf.has(start)) continue;
    const trail: string[] = [];
    let cursor: string | undefined = start;
    while (cursor !== undefined && !depthOf.has(cursor)) {
      trail.push(cursor);
      cursor = parentById.get(cursor);
    }
    let parentDepth = cursor !== undefined ? (depthOf.get(cursor) ?? 0) : 0;
    let parentCap = cursor !== undefined ? capAncestorOf.get(cursor) : undefined;
    for (let i = trail.length - 1; i >= 0; i--) {
      const id = trail[i];
      const depth = parentDepth + 1;
      depthOf.set(id, depth);
      const cap = depth <= MAX_IMPORT_DEPTH ? id : (parentCap ?? id);
      capAncestorOf.set(id, cap);
      parentDepth = depth;
      parentCap = cap;
    }
  }
  return { depthOf, capAncestorOf };
}

function buildItemTree(items: readonly HttpItem[], notes: ExportNote[]): unknown[] {
  const folderNodes = new Map<string, ExportFolderNode>();
  const rawParents = new Map<string, string | undefined>();
  for (const item of items) {
    if (item.kind === 'folder') {
      folderNodes.set(item.id, exportFolderNode(item));
    }
  }
  for (const item of items) {
    if (item.kind !== 'folder') continue;
    const validParent =
      item.parentId !== undefined && item.parentId !== item.id && folderNodes.has(item.parentId)
        ? item.parentId
        : undefined;
    rawParents.set(item.id, validParent);
  }

  const parentById = breakFolderCycles(rawParents);
  const { depthOf, capAncestorOf } = computeFolderPlacement(parentById);

  const rootItems: unknown[] = [];
  let unsupportedSkipped = 0;
  let foldersFlattened = 0;
  let requestsWithChecks = 0;
  let sockets = 0;

  for (const item of items) {
    if (item.kind === 'unsupported') {
      unsupportedSkipped++;
      continue;
    }
    if (item.kind === 'folder') {
      const node = folderNodes.get(item.id);
      if (!node) continue;
      const parentId = parentById.get(item.id);
      const depth = depthOf.get(item.id) ?? 1;
      if (parentId === undefined) {
        rootItems.push(node);
      } else if (depth > MAX_IMPORT_DEPTH) {
        foldersFlattened++;
        const capId = capAncestorOf.get(parentId) ?? parentId;
        const capNode = folderNodes.get(capId);
        if (capNode) capNode.item.push(node);
        else rootItems.push(node);
      } else {
        const parentNode = folderNodes.get(parentId);
        if (parentNode) parentNode.item.push(node);
        else rootItems.push(node);
      }
      continue;
    }

    if (item.request.socket) {
      sockets++;
      continue;
    }
    const { checks = [], captures = [], scripts } = item;
    if (checks.length + captures.length + scriptTextsOf(scripts).length > 0) requestsWithChecks++;
    const reqNode = exportRequestItem(item);
    const parentNode = item.parentId !== undefined ? folderNodes.get(item.parentId) : undefined;
    if (parentNode) parentNode.item.push(reqNode);
    else rootItems.push(reqNode);
  }

  if (unsupportedSkipped > 0) {
    notes.push({ kind: 'unsupported-items-skipped', count: unsupportedSkipped });
  }
  if (foldersFlattened > 0) {
    notes.push({ kind: 'folders-flattened', count: foldersFlattened });
  }
  if (sockets > 0) notes.push({ kind: 'sockets-omitted', count: sockets });
  const ownEnvironments = items.filter(
    item =>
      item.kind !== 'unsupported' &&
      (item.environment?.environmentId !== undefined ||
        (item.kind === 'request' && (item.environment?.values ?? []).length > 0))
  ).length;
  if (ownEnvironments > 0) {
    notes.push({ kind: 'own-environments-omitted', count: ownEnvironments });
  }
  if (requestsWithChecks > 0) notes.push({ kind: 'checks-omitted', count: requestsWithChecks });
  return rootItems;
}

/**
 * Exports a Darang collection to collection JSON v2.1, keeping secrets as `{{references}}`.
 * Does not refuse literal credentials: the caller prompts the user before exporting.
 */
export function writeCollectionJson(
  collection: HttpCollection,
  name = 'Collection'
): CollectionExportResult {
  const notes: ExportNote[] = [];
  const auth = exportAuth(collection.auth);
  const events = readImportedScripts(collection);
  const doc: Record<string, unknown> = {
    info: {
      name,
      schema: COLLECTION_SCHEMA_V21
    },
    ...(collection.variables.length > 0 ? { variable: exportKv(collection.variables) } : {}),
    ...(auth ? { auth } : {}),
    ...(events ? { event: events } : {}),
    item: buildItemTree(collection.items, notes)
  };
  return { json: JSON.stringify(doc, null, 2), notes };
}
