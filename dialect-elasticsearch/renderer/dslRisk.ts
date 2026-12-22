/**
 * How much damage a Query DSL request can do if it runs — the DSL-mode
 * equivalent of `src/utils/sql/sqlRisk.ts`'s `assessSqlRisk`, used to gate the same
 * kind of confirmation dialog before a destructive request executes. The engine's
 * "full DSL method support" means the
 * query editor can now issue any method/path, including ones that permanently delete
 * an index or every document matching a query — this is the safety net that replaced
 * the earlier hardcoded "_search only" restriction.
 *
 * Deliberately narrow, same reasoning as assessSqlRisk: only `destructive` requests
 * are gated. Ordinary document writes (PUT/POST _doc, _update, index/mapping
 * creation) aren't, or the confirmation would fire on nearly every request and get
 * dismissed on reflex.
 */
import { parseDslRequestLine } from './dslConsole';

export type DslRisk = 'read' | 'write' | 'destructive';

export interface DslRiskAssessment {
  risk: DslRisk;
  method: string;
  path: string;
}

/**
 * Extracts method and path from a DSL console request line, delegating to `parseDslRequestLine`
 * from `./dslConsole`. Defaults to `{ method: 'POST', path: '_search' }` if no request line is present
 * (bare JSON body = _search, per the adapter).
 *
 * NOTE: Kept in sync with:
 * 1. extensions/dialect-elasticsearch/renderer/dslConsole.ts (DSL_REQUEST_LINE_REGEX, parseDslRequestLine, parseDslBlocks)
 * 2. the search engine's adapter (parseConsoleRequestLine)
 */
export function parseRequestLine(text: string): { method: string; path: string } {
  const lines = text.split('\n');
  let firstLine = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//')) {
      firstLine = trimmed;
      break;
    }
  }
  const parsed = parseDslRequestLine(firstLine);
  if (!parsed) return { method: 'POST', path: '_search' }; // bare JSON body = _search, per the adapter
  return { method: parsed.method, path: parsed.path };
}

/** Endpoints whose damage is unconditional on the verb typed (any method reaching
 *  them is destructive) vs. ones that are only destructive for a specific verb
 *  (`_cluster/settings`/`_close` are safe, ordinary reads under GET). */
const DESTRUCTIVE_PATH_SUFFIXES = ['_delete_by_query', '_bulk'];
const DESTRUCTIVE_ONLY_FOR_WRITE_METHODS = new Set(['PUT', 'POST']);
const WRITE_GATED_PATH_SUFFIXES = ['_close', '_cluster/settings'];

export function assessDslRisk(text: string): DslRiskAssessment {
  const { method, path } = parseRequestLine(text);

  if (method === 'DELETE') {
    return { risk: 'destructive', method, path };
  }
  if (DESTRUCTIVE_PATH_SUFFIXES.some(suffix => path === suffix || path.endsWith(`/${suffix}`))) {
    return { risk: 'destructive', method, path };
  }
  if (
    DESTRUCTIVE_ONLY_FOR_WRITE_METHODS.has(method) &&
    WRITE_GATED_PATH_SUFFIXES.some(suffix => path === suffix || path.endsWith(`/${suffix}`))
  ) {
    return { risk: 'destructive', method, path };
  }
  if (/^(?:([^/]+)\/)?_search$/.test(path) && (method === 'GET' || method === 'POST')) {
    return { risk: 'read', method, path };
  }
  return { risk: 'write', method, path };
}
