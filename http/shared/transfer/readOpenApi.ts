import type {
  HttpCollection,
  HttpFolder,
  HttpItem,
  HttpRequestItem,
  HttpVariable
} from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE, COLLECTION_VERSION } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_ITEMS, UNSAFE_KEYS } from './bounds';
import type { PathVarState } from './collectionJsonUrl';
import type { OpenApiEnvironment, OpenApiImportResult } from './importResult';
import { moveSecrets } from './moveSecrets';
import { readOpenApiBodyWithHeader } from './openApiBody';
import {
  checkOpenApiVersion,
  isPlainObject,
  looksLikeOpenApi,
  neutralizeTemplateBraces,
  parseOpenApiDocument,
  readOpenApiScalar
} from './openApiDocument';
import {
  MAX_DOC_FIELDS,
  MAX_REQUEST_FIELDS,
  createDocBodyBudget,
  createSchemaCache,
  type OpenApiDocBodyBudget,
  type OpenApiSchemaCache
} from './openApiLimits';
import {
  buildOpenApiPathUrl,
  mergeOpenApiParameters,
  readOpenApiParameters
} from './openApiParams';
import { buildOpenApiNotes, moveEnvironmentSecrets } from './openApiPostProcess';
import { createRefResolver, type OpenApiRefResolver } from './openApiRefs';
import {
  appendExtraSecurityCredentials,
  createOpenApiSecurity,
  type OpenApiSecurityContext
} from './openApiSecurity';
import { readTopLevelServers, resolveOperationServerOverride } from './openApiServers';

export { looksLikeOpenApi };
export type { OpenApiEnvironment, OpenApiImportResult };

const HTTP_METHODS: ReadonlySet<string> = new Set([
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace'
]);

interface CollectedOperation {
  path: string;
  method: string;
  pathItem: Record<string, unknown>;
  operation: Record<string, unknown>;
}

interface TopTagsInfo {
  order: string[];
  docs: Map<string, string>;
}

interface BuildOpsContext {
  resolver: OpenApiRefResolver;
  security: OpenApiSecurityContext;
  topServerSignature: string;
  pathVarState: PathVarState;
  schemaCache: OpenApiSchemaCache;
  docBodyBudget: OpenApiDocBodyBudget;
  makeId: (prefix: string) => string;
  relativeServers: number;
  serversSkipped: number;
  serverOverrides: number;
  cookieParams: number;
  /** Parameters and headers of the requests so far. */
  fields: number;
  skippedParams: number;
}

function readTopTags(rawTags: unknown): TopTagsInfo {
  const order: string[] = [];
  const docs = new Map<string, string>();
  const seen = new Set<string>();
  if (!Array.isArray(rawTags)) return { order, docs };
  for (const entry of rawTags) {
    if (!isPlainObject(entry) || typeof entry.name !== 'string') continue;
    const name = entry.name.trim();
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    order.push(name);
    if (typeof entry.description === 'string' && entry.description !== '') {
      docs.set(name, neutralizeTemplateBraces(entry.description));
    }
  }
  return { order, docs };
}

function firstOperationTag(rawTags: unknown): string | undefined {
  if (!Array.isArray(rawTags)) return undefined;
  for (const entry of rawTags) {
    if (typeof entry === 'string' && entry.trim() !== '') return entry.trim();
  }
  return undefined;
}

function operationNameOf(op: Record<string, unknown>, method: string, path: string): string {
  if (typeof op.summary === 'string' && op.summary.trim() !== '') return op.summary.trim();
  if (typeof op.operationId === 'string' && op.operationId.trim() !== '') {
    return op.operationId.trim();
  }
  return `${method} ${path}`;
}

function collectOperations(
  paths: Record<string, unknown>,
  resolver: OpenApiRefResolver
): { ok: true; ops: CollectedOperation[] } | { ok: false; message: string } {
  const ops: CollectedOperation[] = [];
  for (const rawPath of Object.keys(paths)) {
    if (UNSAFE_KEYS.has(rawPath) || !Object.hasOwn(paths, rawPath)) continue;
    const resolvedItem = resolver.resolveObject(paths[rawPath]);
    if (!resolvedItem) continue;
    const pathItem = resolvedItem.record;
    for (const methodKey of Object.keys(pathItem)) {
      if (UNSAFE_KEYS.has(methodKey) || !Object.hasOwn(pathItem, methodKey)) continue;
      const lower = methodKey.toLowerCase();
      if (!HTTP_METHODS.has(lower)) continue;
      const opVal = pathItem[methodKey];
      if (!isPlainObject(opVal)) continue;
      ops.push({ path: rawPath, method: lower.toUpperCase(), pathItem, operation: opVal });
      if (ops.length > MAX_IMPORT_ITEMS) {
        return { ok: false, message: 'The OpenAPI document exceeds the 20,000 item limit.' };
      }
    }
  }
  return { ok: true, ops };
}

function buildRequestItem(entry: CollectedOperation, ctx: BuildOpsContext): HttpRequestItem {
  const serverChoice = resolveOperationServerOverride(
    entry.operation.servers,
    entry.pathItem.servers,
    ctx.topServerSignature
  );
  let basePrefix = '{{baseUrl}}';
  if (serverChoice.kind === 'override') {
    basePrefix = serverChoice.baseUrl;
    ctx.serverOverrides++;
  } else if (serverChoice.kind === 'relative') ctx.relativeServers++;
  else if (serverChoice.kind === 'skipped') ctx.serversSkipped++;

  const mergedParams = mergeOpenApiParameters(
    entry.pathItem.parameters,
    entry.operation.parameters,
    ctx.resolver
  );
  const requestMaxFields = Math.max(0, Math.min(MAX_REQUEST_FIELDS, MAX_DOC_FIELDS - ctx.fields));
  const params = readOpenApiParameters(mergedParams, ctx.resolver, ctx.makeId, requestMaxFields);
  ctx.cookieParams += params.cookieCount;
  ctx.fields += params.queryFields.length + params.headerFields.length;
  ctx.skippedParams += params.skippedCount;
  const url = buildOpenApiPathUrl(basePrefix, entry.path, params.pathParams, ctx.pathVarState);
  const bodyResult = readOpenApiBodyWithHeader(
    entry.operation.requestBody,
    ctx.resolver,
    ctx.makeId,
    ctx.schemaCache,
    ctx.docBodyBudget
  );
  if (bodyResult?.contentTypeHeader !== undefined) {
    params.headerFields.push({
      id: ctx.makeId('hdr'),
      name: 'Content-Type',
      value: bodyResult.contentTypeHeader
    });
  }
  const opSec = ctx.security.resolveOperationSecurity(entry.operation.security);
  const extraRemaining = Math.max(
    0,
    Math.min(
      MAX_REQUEST_FIELDS - (params.queryFields.length + params.headerFields.length),
      MAX_DOC_FIELDS - ctx.fields
    )
  );
  const extra = appendExtraSecurityCredentials(
    params.headerFields,
    params.queryFields,
    opSec.extraCredentials,
    ctx.makeId,
    extraRemaining
  );
  ctx.fields += extra.added;
  ctx.skippedParams += extra.skipped;
  const docs =
    typeof entry.operation.description === 'string' && entry.operation.description !== ''
      ? { markdown: neutralizeTemplateBraces(entry.operation.description) }
      : undefined;

  return {
    kind: 'request',
    id: ctx.makeId('req'),
    name: operationNameOf(entry.operation, entry.method, entry.path),
    request: {
      method: entry.method,
      url,
      params: params.queryFields,
      headers: params.headerFields,
      ...(bodyResult !== undefined ? { body: bodyResult.body } : {}),
      auth: opSec.auth
    },
    ...(docs !== undefined ? { docs } : {})
  };
}

function assembleItems(
  requestsByTag: ReadonlyMap<string, HttpRequestItem[]>,
  untagged: readonly HttpRequestItem[],
  topTags: TopTagsInfo,
  makeId: (prefix: string) => string
): { ok: true; items: HttpItem[] } | { ok: false; message: string } {
  const orderedTags: string[] = [];
  const placed = new Set<string>();
  for (const tag of topTags.order) {
    if (requestsByTag.has(tag)) {
      orderedTags.push(tag);
      placed.add(tag);
    }
  }
  for (const tag of requestsByTag.keys()) {
    if (!placed.has(tag)) orderedTags.push(tag);
  }

  let totalItems = orderedTags.length + untagged.length;
  for (const list of requestsByTag.values()) totalItems += list.length;
  if (totalItems > MAX_IMPORT_ITEMS) {
    return { ok: false, message: 'The OpenAPI document exceeds the 20,000 item limit.' };
  }

  const items: HttpItem[] = [];
  for (const tag of orderedTags) {
    const folderId = makeId('folder');
    const desc = topTags.docs.get(tag);
    const folder: HttpFolder = {
      kind: 'folder',
      id: folderId,
      name: tag,
      ...(desc !== undefined ? { docs: { markdown: desc } } : {})
    };
    items.push(folder);
    for (const req of requestsByTag.get(tag) ?? []) {
      items.push({ ...req, parentId: folderId });
    }
  }
  for (const req of untagged) items.push(req);
  return { ok: true, items };
}

function groupOperationsByTag(
  ops: readonly CollectedOperation[],
  ctx: BuildOpsContext
): { requestsByTag: Map<string, HttpRequestItem[]>; untagged: HttpRequestItem[] } {
  const requestsByTag = new Map<string, HttpRequestItem[]>();
  const untagged: HttpRequestItem[] = [];
  for (const entry of ops) {
    const reqItem = buildRequestItem(entry, ctx);
    const tag = firstOperationTag(entry.operation.tags);
    if (tag !== undefined) {
      let group = requestsByTag.get(tag);
      if (!group) {
        group = [];
        requestsByTag.set(tag, group);
      }
      group.push(reqItem);
    } else {
      untagged.push(reqItem);
    }
  }
  return { requestsByTag, untagged };
}

function buildPathVariables(
  pathVarState: PathVarState,
  makeId: (prefix: string) => string
): HttpVariable[] {
  const variables: HttpVariable[] = [];
  for (const [name, info] of pathVarState.pathVars) {
    variables.push({
      id: makeId('var'),
      name,
      value: info.value,
      ...(info.description !== undefined ? { description: info.description } : {})
    });
  }
  return variables;
}

function readOpenApiInner(text: string): OpenApiImportResult {
  const parsed = parseOpenApiDocument(text);
  if (!parsed.ok) return parsed;
  const root = parsed.value as Record<string, unknown>;
  const versionError = checkOpenApiVersion(root);
  if (versionError) return { ok: false, message: versionError };
  if (root.paths !== undefined && !isPlainObject(root.paths)) {
    return { ok: false, message: 'The OpenAPI "paths" field must be an object.' };
  }

  let nextId = 1;
  const makeId = (prefix: string): string => `${prefix}_${nextId++}`;
  const resolver = createRefResolver(root);
  const topServers = readTopLevelServers(root.servers, makeId);
  const collected = collectOperations(isPlainObject(root.paths) ? root.paths : {}, resolver);
  if (!collected.ok) return collected;

  const security = createOpenApiSecurity(
    root,
    collected.ops.map(op => op.operation.security),
    resolver
  );
  const ctx: BuildOpsContext = {
    resolver,
    security,
    topServerSignature: topServers.topServerSignature,
    pathVarState: {
      usedVarNames: new Set(['baseUrl', ...security.getAllocatedSecretNames()]),
      collectionVarValues: new Map(),
      pathVarFirst: new Map(),
      pathVarByValue: new Map(),
      pathVarNextSuffix: new Map(),
      pathVars: new Map()
    },
    schemaCache: createSchemaCache(),
    docBodyBudget: createDocBodyBudget(),
    makeId,
    relativeServers: topServers.relativeServerCount,
    serversSkipped: topServers.serversSkipped,
    serverOverrides: 0,
    cookieParams: 0,
    fields: 0,
    skippedParams: 0
  };

  const { requestsByTag, untagged } = groupOperationsByTag(collected.ops, ctx);
  const assembled = assembleItems(requestsByTag, untagged, readTopTags(root.tags), makeId);
  if (!assembled.ok) return assembled;

  // Empty placeholder variables reserve auth secret names inside `moveSecrets` without emitting secrets.
  const placeholders = security.getPlaceholderSecrets();
  const reserveIds = new Set<string>();
  const reservedVars: HttpVariable[] = placeholders.map(p => {
    const id = makeId('reserve');
    reserveIds.add(id);
    return { id, name: p.name, value: '' };
  });

  const rawCollection: HttpCollection = {
    type: COLLECTION_TYPE,
    version: COLLECTION_VERSION,
    variables: [...buildPathVariables(ctx.pathVarState, makeId), ...reservedVars],
    ...(security.collectionAuth !== undefined ? { auth: security.collectionAuth } : {}),
    items: assembled.items
  };

  const moved = moveSecrets(rawCollection);
  const collection: HttpCollection = {
    ...moved.collection,
    variables: moved.collection.variables.filter(v => !reserveIds.has(v.id))
  };
  const allSecrets = [...moved.secrets, ...placeholders];
  const envMoved = moveEnvironmentSecrets(topServers.environments, [
    ...allSecrets.map(s => s.name),
    ...collection.variables.map(v => v.name)
  ]);

  return {
    ok: true,
    name: isPlainObject(root.info) ? readOpenApiScalar(root.info.title).trim() : '',
    collection,
    environments: envMoved.environments,
    secrets: [...allSecrets, ...envMoved.movedSecrets],
    notes: buildOpenApiNotes({
      movedSecretsCount: moved.secrets.length + envMoved.movedSecrets.length,
      credentialsInBody: moved.credentialsInBody,
      remoteRefs: resolver.getRemoteRefCount(),
      relativeServers: ctx.relativeServers,
      serversSkipped: ctx.serversSkipped,
      serverOverrides: ctx.serverOverrides,
      cookieParams: ctx.cookieParams,
      skippedParams: ctx.skippedParams,
      bodiesLeftEmpty: ctx.docBodyBudget.bodiesLeftEmpty,
      unsupportedSchemes: security.getUnsupportedSchemes(),
      droppedSchemes: security.getDroppedSchemes()
    })
  };
}

/** Reads an OpenAPI 3.0.x or 3.1.x JSON or YAML document into a Darang collection and environments. */
export function readOpenApi(text: string): OpenApiImportResult {
  try {
    return readOpenApiInner(text);
  } catch {
    return { ok: false, message: 'Failed to read OpenAPI document.' };
  }
}
