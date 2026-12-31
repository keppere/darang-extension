import {
  isSearchPath,
  parseConsoleRequest
} from '@ext/dialect-elasticsearch/shared/consoleRequest';
import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';

/**
 * How much damage a request can do, to ask before it runs. `destructive` is one that deletes or changes many documents,
 * an index or the cluster, or replaces a document. Adding a document or an index is a `write` and is not asked about, or
 * the question would come so often that nobody reads it.
 */
export type DslRisk = 'read' | 'write' | 'destructive';

export interface DslRiskAssessment {
  risk: DslRisk;
  method: string;
  path: string;
}

/** Endpoints that delete or change much, wherever they are in the path, when they are not only read. */
const DESTRUCTIVE_ENDPOINTS: ReadonlySet<string> = new Set([
  '_delete_by_query',
  '_update_by_query',
  '_bulk',
  '_reindex',
  '_close',
  '_settings',
  // `PUT idx/_block/write` stops all writes to an index.
  '_block',
  // A restore writes over closed indexes; `_reset` empties what a transform or a job wrote.
  '_restore',
  '_reset',
  '_cleanup',
  // Lifecycles delete indexes when they get old, and can be told to at once.
  '_ilm',
  '_slm',
  '_lifecycle'
]);

/** Writes to `_cluster` that change nothing. */
const HARMLESS_CLUSTER_WRITES = /^_cluster\/allocation\/explain$/;

/** The parts of a path as the server reads them. `undefined` when it is not a path the server can decode. */
function pathParts(path: string): string[] | undefined {
  try {
    return decodeURIComponent(path)
      .toLowerCase()
      .split(/[/\\?]/)
      .filter(Boolean);
  } catch {
    return undefined;
  }
}

function removesIndex(body: string): boolean {
  try {
    const parsed = parseExactJson(body);
    if (!isJsonObject(parsed) || !Array.isArray(parsed.actions)) return true;
    return parsed.actions.some(action => !isJsonObject(action) || 'remove_index' in action);
  } catch {
    return true;
  }
}

/** `idx/_doc/1`, or `idx/type/1` on an old server: the document that has the id is replaced. */
function replacesDocument(parts: readonly string[], querystring: string | undefined): boolean {
  if (parts.length < 3) return false;
  const [index, endpoint] = parts;
  if (index.startsWith('_') || (endpoint.startsWith('_') && endpoint !== '_doc')) return false;
  return new URLSearchParams(querystring).get('op_type') !== 'create';
}

function isDestructiveWrite(path: string, querystring: string | undefined, body: string): boolean {
  const parts = pathParts(path);
  if (!parts || parts.some(part => part === '.' || part === '..')) return true;
  if (parts.some(part => DESTRUCTIVE_ENDPOINTS.has(part))) return true;
  if (parts[0] === '_cluster') return !HARMLESS_CLUSTER_WRITES.test(parts.join('/'));
  if (parts[0] === '_aliases') return removesIndex(body);
  return replacesDocument(parts, querystring);
}

export function assessDslRisk(text: string): DslRiskAssessment {
  const { method = 'POST', path = '_search', querystring, body } = parseConsoleRequest(text);
  const assess = (risk: DslRisk) => ({ risk, method, path });

  if (method === 'DELETE') return assess('destructive');
  if (isSearchPath(path) && method !== 'PUT') return assess('read');
  if (method === 'GET' || method === 'HEAD') return assess('write');
  return assess(isDestructiveWrite(path, querystring, body) ? 'destructive' : 'write');
}

/** Settings of an index that delete nothing, now or later, and whose old value can be set again. */
const HARMLESS_INDEX_SETTINGS: ReadonlySet<string> = new Set([
  'number_of_replicas',
  'auto_expand_replicas',
  'refresh_interval',
  'max_result_window'
]);

/** The full names of all settings in a body, which may write them nested, with dots, or both. */
function settingNames(value: unknown, prefix = ''): string[] {
  if (!isJsonObject(value)) return [prefix];
  return Object.entries(value).flatMap(([name, inner]) =>
    settingNames(inner, prefix ? `${prefix}.${name}` : name)
  );
}

/** Whether the request only changes settings of indexes that can be put back. */
export function changesOnlyHarmlessSettings(text: string): boolean {
  const { method, path = '', body } = parseConsoleRequest(text);
  const [index, endpoint, ...rest] = pathParts(path) ?? [];
  if (method !== 'PUT' || endpoint !== '_settings' || rest.length > 0) return false;
  if (index.startsWith('_') || index.startsWith('.')) return false;
  try {
    const names = settingNames(parseExactJson(body)).map(name =>
      name.replace(/^settings\./, '').replace(/^index\./, '')
    );
    return names.length > 0 && names.every(name => HARMLESS_INDEX_SETTINGS.has(name));
  } catch {
    return false;
  }
}

/** Endpoints that make, remove, open, close or rename an index, or may do so. */
const INDEX_LIST_ENDPOINTS: ReadonlySet<string> = new Set([
  '_aliases',
  '_alias',
  '_clone',
  '_split',
  '_shrink',
  '_rollover',
  '_reindex',
  '_restore',
  '_data_stream',
  '_open',
  '_close',
  '_downsample'
]);

/**
 * Whether the request may have changed which indexes there are. A document written to an index that does not exist makes
 * it: such a write is the first of its shard (`_seq_no` 0).
 */
export function changesIndexList(
  text: string,
  rows: readonly Record<string, unknown>[] = []
): boolean {
  const { method, path } = parseConsoleRequest(text);
  if (method === undefined || path === undefined || method === 'GET' || method === 'HEAD') {
    return false;
  }
  const parts = pathParts(path) ?? [];
  if (parts.length === 1 && !parts[0].startsWith('_')) return true;
  if (parts.some(part => INDEX_LIST_ENDPOINTS.has(part))) return true;
  return rows.some(row => row._seq_no === 0 && row.result === 'created');
}
