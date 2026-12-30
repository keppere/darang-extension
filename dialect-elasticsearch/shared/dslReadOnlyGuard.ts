import { errorMessage } from '@shared/utils/errors';
import type { EsqlVerdict } from './esqlReadOnlyGuard';
import { parseConsoleRequest } from './consoleRequest';

/** Whether a console request may run in a read-only context, as the worker will judge it again. */
export function assessDslReadOnly(text: string): EsqlVerdict {
  const { method, path, querystring } = parseConsoleRequest(text);
  try {
    assertReadOnlyDsl(method, path, querystring);
    return { allowed: true };
  } catch (err) {
    return { allowed: false, reason: errorMessage(err) };
  }
}

/**
 * In DSL mode with `opts.readOnly === true`, only explicit read endpoints are allowed:
 * `_search`, `_count`, `_msearch`, `_mget`, `_mapping`, `_settings` (GET), `_cat/*`,
 * `_cluster/health`, `_field_caps`, `_validate/query`, `_explain`, `_analyze`.
 * Search-like endpoints allow GET and POST; the rest allow GET only.
 * Mutating endpoints and methods are refused with a clear error before any network call.
 * Path traversal (`..`), encoded slashes (`%2f`, `%5c`, `\`), and query-string tricks
 * (`/_search?pretty/../_bulk`) are rejected.
 */
export function assertReadOnlyDsl(
  method: string | undefined,
  path: string | undefined,
  querystring: string | undefined,
  rawPath?: string
): void {
  const checkRaw = (str: string | undefined, label: string) => {
    if (!str) return;
    if (/%2f/i.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains encoded slash (%2f)`
      );
    }
    if (/%5c/i.test(str) || /\\/.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains backslash or encoded backslash`
      );
    }
    if (/%3f/i.test(str)) {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode: ${label} contains encoded question mark (%3f)`
      );
    }
  };

  checkRaw(rawPath, 'path');
  checkRaw(path, 'path');
  checkRaw(querystring, 'query string');

  let decodedPath = path || '';
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: invalid URI encoding in path'
    );
  }

  let decodedQuery = querystring || '';
  try {
    decodedQuery = decodeURIComponent(decodedQuery);
  } catch {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: invalid URI encoding in query string'
    );
  }

  if (
    decodedPath.includes('..') ||
    (path && path.includes('..')) ||
    (rawPath && rawPath.includes('..'))
  ) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: path traversal ("..") is forbidden'
    );
  }
  if (decodedQuery.includes('..') || (querystring && querystring.includes('..'))) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: path traversal ("..") is forbidden in query string'
    );
  }

  const normMethod = (method || 'GET').toUpperCase().trim();
  if (normMethod !== 'GET' && normMethod !== 'POST') {
    throw new Error(
      `Cannot execute mutating DSL operation in read-only mode (${normMethod} method is not allowed)`
    );
  }

  // Bare JSON body without request line is treated as bare _search
  if (path === undefined) {
    return;
  }

  const cleanPath = decodedPath.toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error(
      'Cannot execute mutating DSL operation in read-only mode: root path is not allowed'
    );
  }

  // _cat/* (GET only)
  if (segments[0] === '_cat' && segments.length >= 2) {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _cat)`
      );
    }
    return;
  }

  // _cluster/health (GET only)
  if (segments[0] === '_cluster' && segments[1] === 'health') {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _cluster/health)`
      );
    }
    return;
  }

  // `POST /idx/_doc/_search` is not a search: it indexes a document whose id is "_search". Any path
  // through the document write endpoints is refused whatever its last segment looks like.
  if (segments.some(seg => seg === '_doc' || seg === '_create' || seg === '_update')) {
    throw new Error(
      `Cannot execute mutating DSL operation in read-only mode: endpoint "${path}" is not allowed`
    );
  }

  const lastSegment = segments[segments.length - 1];

  // _settings (GET only)
  if (lastSegment === '_settings') {
    if (normMethod !== 'GET') {
      throw new Error(
        `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _settings)`
      );
    }
    return;
  }

  // _mapping (GET only)
  const mappingIdx = segments.indexOf('_mapping');
  if (mappingIdx !== -1) {
    if (mappingIdx === segments.length - 1 || segments[mappingIdx + 1] === 'field') {
      if (normMethod !== 'GET') {
        throw new Error(
          `Cannot execute mutating DSL operation in read-only mode (${normMethod} is not allowed for _mapping)`
        );
      }
      return;
    }
  }

  // _validate/query (GET or POST)
  if (
    segments.length >= 2 &&
    segments[segments.length - 2] === '_validate' &&
    lastSegment === 'query'
  ) {
    return;
  }

  // _explain (GET or POST, bare or <index>/_explain/<id>)
  if (
    (segments.length >= 2 && segments[segments.length - 2] === '_explain') ||
    lastSegment === '_explain'
  ) {
    return;
  }

  // Search-like endpoints: _search, _count, _msearch, _mget, _field_caps, _analyze (GET or POST)
  const searchLike = new Set(['_search', '_count', '_msearch', '_mget', '_field_caps', '_analyze']);
  if (searchLike.has(lastSegment)) {
    return;
  }

  throw new Error(
    `Cannot execute mutating DSL operation in read-only mode: endpoint "${path}" is not allowed`
  );
}
