import { isRecord } from '@shared/utils/guards';
import type {
  HttpCollection,
  HttpDocs,
  HttpFolder,
  HttpItem,
  HttpRequestItem,
  HttpRequestTemplate,
  HttpVariable
} from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_DEPTH, MAX_IMPORT_ITEMS, parseBoundedJson } from './bounds';
import {
  makeCollectionId,
  readDescription,
  readDocs,
  readJsonText,
  readKvFields,
  readScripts,
  readV2Auth,
  readV2Body,
  type CollectionReadContext
} from './collectionJsonParts';
import { readV2Url } from './collectionJsonUrl';
import type { CollectionImportResult, ImportedScript, ImportNote } from './importResult';
import { moveSecrets } from './moveSecrets';

export interface ImportedCollection extends HttpCollection {
  importedScripts?: ImportedScript[];
}

export interface ImportedFolder extends HttpFolder {
  importedScripts?: ImportedScript[];
}

export interface ImportedRequestItem extends HttpRequestItem {
  importedScripts?: ImportedScript[];
}

function readRequestTemplate(
  raw: unknown,
  ctx: CollectionReadContext
): { request: HttpRequestTemplate; docs?: HttpDocs } {
  if (typeof raw === 'string') {
    const { url, params } = readV2Url(raw, ctx);
    return {
      request: { method: 'GET', url, params, headers: [], auth: { kind: 'inherit' } }
    };
  }
  const record = isRecord(raw) ? raw : {};
  const headers = readKvFields(record.header, ctx, 'hdr');
  const { url, params } = readV2Url(record.url, ctx);
  const body = readV2Body(record.body, headers, ctx);
  const auth = readV2Auth(record.auth, ctx, true);
  const method = readJsonText(record.method).trim() || 'GET';
  return {
    request: {
      method,
      url,
      params,
      headers,
      ...(body ? { body } : {}),
      ...(auth ? { auth } : {})
    },
    docs: readDocs(record.description)
  };
}

function readVariables(
  raw: unknown,
  ctx: CollectionReadContext
): { variables: HttpVariable[]; secretVariableIds: Set<string> } {
  const variables: HttpVariable[] = [];
  const secretVariableIds = new Set<string>();
  if (!Array.isArray(raw)) return { variables, secretVariableIds };
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = makeCollectionId(ctx, 'var');
    const description = readDescription(entry.description);
    if (entry.type === 'secret') secretVariableIds.add(id);
    variables.push({
      id,
      name: readJsonText(entry.key ?? entry.name),
      value: readJsonText(entry.value),
      ...(entry.disabled === true ? { enabled: false } : {}),
      ...(description !== undefined ? { description } : {})
    });
  }
  return { variables, secretVariableIds };
}

function flattenItems(
  rootItems: readonly unknown[],
  ctx: CollectionReadContext
): { ok: true; items: HttpItem[] } | { ok: false; message: string } {
  const items: HttpItem[] = [];
  const stack: Array<{ entry: unknown; parentId?: string; depth: number }> = [];
  for (let i = rootItems.length - 1; i >= 0; i--) {
    stack.push({ entry: rootItems[i], parentId: undefined, depth: 1 });
  }

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    if (frame.depth > MAX_IMPORT_DEPTH) {
      return { ok: false, message: 'The collection folders are nested too deeply.' };
    }
    if (!isRecord(frame.entry)) continue;
    const entry = frame.entry;
    if (items.length >= MAX_IMPORT_ITEMS) {
      return { ok: false, message: 'The collection exceeds the 20,000 item limit.' };
    }
    const scripts = readScripts(entry.event, ctx);
    const name = readJsonText(entry.name).trim() || 'Untitled';
    if (Array.isArray(entry.item)) {
      const id = makeCollectionId(ctx, 'folder');
      const docs = readDocs(entry.description);
      const auth = readV2Auth(entry.auth, ctx, true);
      const folder: ImportedFolder = {
        kind: 'folder',
        id,
        ...(frame.parentId ? { parentId: frame.parentId } : {}),
        name,
        ...(auth ? { auth } : {}),
        ...(docs ? { docs } : {}),
        ...(scripts ? { importedScripts: scripts } : {})
      };
      items.push(folder);
      for (let i = entry.item.length - 1; i >= 0; i--) {
        stack.push({ entry: entry.item[i], parentId: id, depth: frame.depth + 1 });
      }
    } else if (entry.request !== undefined) {
      if (Array.isArray(entry.response)) ctx.examplesCount += entry.response.length;
      const { request, docs: reqDocs } = readRequestTemplate(entry.request, ctx);
      const docs = reqDocs ?? readDocs(entry.description);
      const reqItem: ImportedRequestItem = {
        kind: 'request',
        id: makeCollectionId(ctx, 'req'),
        ...(frame.parentId ? { parentId: frame.parentId } : {}),
        name,
        request,
        ...(docs ? { docs } : {}),
        ...(scripts ? { importedScripts: scripts } : {})
      };
      items.push(reqItem);
    }
  }
  return { ok: true, items };
}

function buildNotes(
  ctx: CollectionReadContext,
  secretCount: number,
  disabledSecretsSkipped: number
): ImportNote[] {
  const notes: ImportNote[] = [];
  if (secretCount > 0) notes.push({ kind: 'secrets-moved', count: secretCount });
  if (disabledSecretsSkipped > 0) {
    notes.push({ kind: 'disabled-secrets-skipped', count: disabledSecretsSkipped });
  }
  if (ctx.filePathsCleared > 0)
    notes.push({ kind: 'file-path-cleared', count: ctx.filePathsCleared });
  if (ctx.scriptsCount > 0) notes.push({ kind: 'scripts-kept', count: ctx.scriptsCount });
  if (ctx.examplesCount > 0) notes.push({ kind: 'examples-omitted', count: ctx.examplesCount });
  if (ctx.graphqlCount > 0) notes.push({ kind: 'graphql-converted', count: ctx.graphqlCount });
  for (const [name, count] of ctx.unsupportedAuth) {
    notes.push(
      count > 1 ? { kind: 'unsupported-auth', name, count } : { kind: 'unsupported-auth', name }
    );
  }
  for (const [name, count] of ctx.unsupportedBody) {
    notes.push(
      count > 1 ? { kind: 'unsupported-body', name, count } : { kind: 'unsupported-body', name }
    );
  }
  return notes;
}

/** Reads a collection JSON v2.1 document into a flat Darang collection with secrets moved out. */
export function readCollectionJson(text: unknown): CollectionImportResult {
  const parsed = parseBoundedJson(text);
  if (!parsed.ok) return parsed;
  const root = parsed.value;
  if (!isRecord(root) || !isRecord(root.info)) {
    return { ok: false, message: 'The JSON is not a collection v2.1 document.' };
  }
  const hasV21Schema = typeof root.info.schema === 'string' && root.info.schema.includes('v2.1');
  if (!hasV21Schema && !Array.isArray(root.item)) {
    return { ok: false, message: 'The JSON is not a collection v2.1 document.' };
  }
  if (root.item !== undefined && !Array.isArray(root.item)) {
    return { ok: false, message: 'The collection items field must be an array.' };
  }

  const ctx: CollectionReadContext = {
    nextId: 1,
    scriptsCount: 0,
    examplesCount: 0,
    graphqlCount: 0,
    filePathsCleared: 0,
    unsupportedAuth: new Map(),
    unsupportedBody: new Map(),
    usedVarNames: new Set(),
    collectionVarValues: new Map(),
    pathVarFirst: new Map(),
    pathVarByValue: new Map(),
    pathVars: new Map()
  };

  const { variables, secretVariableIds } = readVariables(root.variable, ctx);
  for (const variable of variables) {
    const trimmed = variable.name.trim();
    if (trimmed === '') continue;
    ctx.usedVarNames.add(trimmed);
    if (!ctx.pathVarFirst.has(trimmed)) ctx.pathVarFirst.set(trimmed, trimmed);
    if (
      variable.enabled !== false &&
      !secretVariableIds.has(variable.id) &&
      !ctx.collectionVarValues.has(trimmed)
    ) {
      ctx.collectionVarValues.set(trimmed, variable.value);
    }
  }

  const rootAuth = readV2Auth(root.auth, ctx, false);
  const rootScripts = readScripts(root.event, ctx);
  const flattened = flattenItems(Array.isArray(root.item) ? root.item : [], ctx);
  if (!flattened.ok) return flattened;

  for (const [name, info] of ctx.pathVars) {
    variables.push({
      id: makeCollectionId(ctx, 'var'),
      name,
      value: info.value,
      ...(info.description ? { description: info.description } : {})
    });
  }

  const rawCollection: ImportedCollection = {
    type: COLLECTION_TYPE,
    version: COLLECTION_VERSION,
    variables,
    ...(rootAuth ? { auth: rootAuth } : {}),
    items: flattened.items,
    ...(rootScripts ? { importedScripts: rootScripts } : {})
  };

  const { collection, secrets, disabledSecretsSkipped } = moveSecrets(rawCollection, {
    secretVariableIds
  });
  return {
    ok: true,
    collection,
    secrets,
    notes: buildNotes(ctx, secrets.length, disabledSecretsSkipped)
  };
}
