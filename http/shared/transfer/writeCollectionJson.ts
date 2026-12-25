import { isRecord } from '@shared/utils/guards';
import type {
  HttpAuth,
  HttpBody,
  HttpCollection,
  HttpField,
  HttpFolder,
  HttpItem,
  HttpPart,
  HttpRequestItem
} from '@ext/http/shared/collection.types';
import type { ImportedScript } from './importResult';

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
          { key: 'scope', value: auth.scope, type: 'string' }
        ]
      };
    case 'unsupported':
      return auth.original;
    default:
      return auth satisfies never;
  }
}

function exportPart(part: HttpPart): Record<string, unknown> | undefined {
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
      return {
        mode: 'formdata',
        formdata: body.parts.map(exportPart).filter(Boolean)
      };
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
  if (!isRecord(source) || !Array.isArray(source.importedScripts)) return undefined;
  const events: ExportEvent[] = [];
  for (const entry of source.importedScripts) {
    if (!isRecord(entry)) continue;
    const script = entry as Partial<ImportedScript>;
    if (typeof script.listen !== 'string' || typeof script.text !== 'string') continue;
    events.push({
      listen: script.listen,
      script: { type: 'text/javascript', exec: script.text.split('\n') }
    });
  }
  return events.length > 0 ? events : undefined;
}

function exportUrl(url: string, params: readonly HttpField[]): Record<string, unknown> {
  if (params.length === 0) {
    return url.includes('?') ? { raw: url, query: [] } : { raw: url };
  }
  const enabledQuery = params
    .filter(p => p.enabled !== false)
    .map(p => `${p.name}=${p.value}`)
    .join('&');
  const raw = enabledQuery === '' ? url : `${url}${url.includes('?') ? '&' : '?'}${enabledQuery}`;
  return { raw, query: exportKv(params) };
}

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
    }
  };
}

function exportFolderNode(folder: HttpFolder): Record<string, unknown> & { item: unknown[] } {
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

function buildItemTree(items: readonly HttpItem[]): unknown[] {
  const folderNodes = new Map<string, Record<string, unknown> & { item: unknown[] }>();
  const parentById = new Map<string, string | undefined>();
  for (const item of items) {
    if (item.kind === 'folder') {
      folderNodes.set(item.id, exportFolderNode(item));
      parentById.set(item.id, item.parentId);
    }
  }

  const rootItems: unknown[] = [];
  for (const item of items) {
    if (item.kind === 'unsupported') continue;
    const node = item.kind === 'folder' ? folderNodes.get(item.id) : exportRequestItem(item);
    if (!node) continue;
    const parent =
      item.parentId !== undefined && item.parentId !== item.id
        ? folderNodes.get(item.parentId)
        : undefined;
    if (parent && !wouldCreateCycle(item.id, item.parentId, parentById)) {
      parent.item.push(node);
    } else {
      rootItems.push(node);
    }
  }
  return rootItems;
}

function wouldCreateCycle(
  id: string,
  parentId: string | undefined,
  parentById: ReadonlyMap<string, string | undefined>
): boolean {
  const seen = new Set<string>([id]);
  let cursor = parentId;
  while (cursor !== undefined) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentById.get(cursor);
  }
  return false;
}

/** Exports a Darang collection to collection JSON v2.1, keeping all secrets as `{{references}}`. */
export function writeCollectionJson(collection: HttpCollection, name = 'Collection'): string {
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
    item: buildItemTree(collection.items)
  };
  return JSON.stringify(doc, null, 2);
}
