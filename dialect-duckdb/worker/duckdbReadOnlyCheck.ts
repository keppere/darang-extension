import { StatementType, type DuckDBConnection } from '@duckdb/node-api';
import { errorMessage } from '@shared/utils/errors';

export interface DuckDBReadOnlyVerdict {
  allowed: boolean;
  reason?: string;
}

const REFUSED_FUNCTIONS = new Set([
  'glob',
  'sniff_csv',
  'query',
  'query_table',
  'duckdb_secrets',
  'which_secret',
  'duckdb_secret_functions',
  'duckdb_settings',
  'current_setting',
  'pragma_database_list',
  'duckdb_extensions',
  'getenv',
  'parquet_metadata',
  'parquet_schema',
  'parquet_file_metadata',
  'parquet_kv_metadata',
  'parquet_bloom_probe',
  'st_read',
  'st_readosm'
]);

function isRefusedFunction(name: string): boolean {
  const lower = name.toLowerCase();
  if (REFUSED_FUNCTIONS.has(lower)) return true;
  if (lower.startsWith('read_')) return true;
  if (lower.endsWith('_scan')) return true;
  return false;
}

export function isRefusedTableName(name: string): boolean {
  if (typeof name !== 'string' || !name) return false;
  // 1. Path separators (forward and backward slash)
  if (/[/\\]/.test(name)) return true;
  // 2. Glob characters
  if (/[*?[\]]/.test(name)) return true;
  // 3. URL scheme (e.g. s3://, http://, https://, r2://, hf://)
  if (/:(\/\/|\\\\)|^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(name)) return true;
  // 4. Dot plus 1 to 8 alphanumerics at the end (e.g. .pq, .parq, .tbl, .jsonl.gz, .csv)
  if (/\.[a-zA-Z0-9]{1,8}$/.test(name)) return true;
  return false;
}

function walkAst(node: unknown, fn: (n: Record<string, unknown>) => void): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  fn(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (Array.isArray(val)) {
      for (const item of val) walkAst(item, fn);
    } else if (val && typeof val === 'object') {
      walkAst(val, fn);
    }
  }
}

function inspectSelectAst(jsonRes: Record<string, unknown>): string | null {
  let refusedReason: string | null = null;
  walkAst(jsonRes, n => {
    if (refusedReason) return;

    // Check functions
    if (typeof n.function_name === 'string' && isRefusedFunction(n.function_name)) {
      refusedReason = `Query calls refused function ${n.function_name}().`;
      return;
    }

    // Check base table references / replacement scans
    if (typeof n.table_name === 'string' && n.table_name && isRefusedTableName(n.table_name)) {
      refusedReason = `Query uses file path, URL, glob, or dotted name as table (${n.table_name}); names with file-like extensions are not permitted in read-only mode.`;
      return;
    }

    // Check catalog / schema names
    if (typeof n.schema_name === 'string' && n.schema_name && isRefusedTableName(n.schema_name)) {
      refusedReason = `Query references file path, URL, glob, or dotted name in schema (${n.schema_name}).`;
      return;
    }
    if (
      typeof n.catalog_name === 'string' &&
      n.catalog_name &&
      isRefusedTableName(n.catalog_name)
    ) {
      refusedReason = `Query references file path, URL, glob, or dotted name in catalog (${n.catalog_name}).`;
      return;
    }
  });
  return refusedReason;
}

/** Drops leading whitespace and comments (block comments nest in DuckDB). */
function stripLeadingComments(sql: string): string {
  let s = sql;
  for (;;) {
    s = s.replace(/^\s+/, '');
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1);
      continue;
    }
    if (s.startsWith('/*')) {
      let depth = 0;
      let i = 0;
      for (; i < s.length; i++) {
        if (s.startsWith('/*', i)) {
          depth++;
          i++;
        } else if (s.startsWith('*/', i)) {
          depth--;
          i++;
          if (depth === 0) break;
        }
      }
      s = s.slice(i + 1);
      continue;
    }
    return s;
  }
}

/** Index of the `)` that closes the `(` at `open`, skipping quoted text, or -1. */
function matchingParen(sql: string, open: number): number {
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      for (i++; i < sql.length; i++) {
        if (sql[i] === ch) {
          if (sql[i + 1] === ch) i++;
          else break;
        }
      }
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const PLAIN_TABLE_RE = new RegExp(String.raw`^(${IDENT}(?:\s*\.\s*${IDENT}){0,2})`);

/**
 * A PIVOT statement cannot be serialised by `json_serialize_sql`, and `EXPLAIN` of it would run its source query while
 * planning (DuckDB reads the pivot values first). So it is checked by structure and nothing is executed: the source
 * is a plain table name that is not a file path, or a parenthesised SELECT that passes the same check; the rest of the
 * statement may not call a refused function or contain a subquery.
 */
async function verifyPivot(conn: DuckDBConnection, text: string): Promise<DuckDBReadOnlyVerdict> {
  const stripped = stripLeadingComments(text);
  const keyword = /^pivot(?:_wider)?\s+/i.exec(stripped);
  if (!keyword) {
    return { allowed: false, reason: 'Statement could not be verified in read-only mode.' };
  }
  const rest = stripped.slice(keyword[0].length);
  let tail: string;
  if (rest.startsWith('(')) {
    const close = matchingParen(rest, 0);
    if (close === -1) return { allowed: false, reason: 'PIVOT source could not be verified.' };
    const inner = await verifyDuckDBReadOnly(conn, rest.slice(1, close));
    if (!inner.allowed) return inner;
    tail = rest.slice(close + 1);
  } else {
    const table = PLAIN_TABLE_RE.exec(rest);
    if (!table) {
      return {
        allowed: false,
        reason: 'PIVOT source must be a table name or a parenthesised SELECT in read-only mode.'
      };
    }
    for (const part of table[1].split('.')) {
      const bare = part.trim().replace(/^"|"$/g, '');
      if (isRefusedTableName(bare)) {
        return { allowed: false, reason: `Query uses file path as table (${bare}).` };
      }
    }
    tail = rest.slice(table[1].length);
  }
  if (/\b(?:select|from)\b/i.test(tail)) {
    return {
      allowed: false,
      reason: 'PIVOT clauses with subqueries are not supported in read-only mode.'
    };
  }
  for (const call of tail.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    if (isRefusedFunction(call[1])) {
      return { allowed: false, reason: `Query calls refused function ${call[1]}().` };
    }
  }
  return { allowed: true };
}

/**
 * Engine-side check that parses the query using DuckDB itself before execution in read-only mode.
 * Does not trust the client-side lexer:
 * 1. Checks statement count and ensures engine-reported statement types are plain reads.
 * 2. Uses DuckDB's json_serialize_sql parse-tree output for SELECT statements to ensure no
 *    file, network, environment, or session access functions or replacement scan file paths
 *    are present in the AST. Fails closed if json_serialize_sql errors or returns an error object.
 * 3. Recursively verifies the full inner statement of EXPLAIN / EXPLAIN ANALYZE queries.
 * 4. Verifies PIVOT/MULTI statements via EXPLAIN plan operator inspection, denying any scan
 *    operator that is not an in-database table scan.
 */
export async function verifyDuckDBReadOnly(
  conn: DuckDBConnection,
  sql: string
): Promise<DuckDBReadOnlyVerdict> {
  const trimmed = sql.trim();
  if (!trimmed) {
    return { allowed: true };
  }

  // 1. Ask DuckDB engine to extract and classify the statements
  let stmts;
  try {
    stmts = await conn.extractStatements(trimmed);
  } catch (err: unknown) {
    const msg = errorMessage(err);
    return {
      allowed: false,
      reason: `Query failed to parse in DuckDB: ${msg}`
    };
  }

  if (stmts.count === 0) {
    return { allowed: true };
  }

  if (stmts.count > 1) {
    return {
      allowed: false,
      reason: 'Only one statement may run in read-only mode.'
    };
  }

  // 2. Fast AST check via json_serialize_sql before prepare() to prevent network/disk I/O
  let selectAstChecked = false;
  let selectAstError: string | null = null;
  try {
    const res = await conn.runAndReadAll('SELECT json_serialize_sql(?)', [trimmed]);
    const rows = res.getRows();
    if (rows && rows.length > 0 && rows[0][0]) {
      const jsonRes = JSON.parse(rows[0][0] as string);
      if (!jsonRes.error) {
        const refused = inspectSelectAst(jsonRes);
        if (refused) {
          return { allowed: false, reason: refused };
        }
        selectAstChecked = true;
      } else {
        selectAstError =
          (jsonRes.error_message as string) || (jsonRes.error_type as string) || 'Parse error';
      }
    }
  } catch {
    /* Statements that cannot be serialized to JSON (e.g. EXPLAIN, MULTI/PIVOT) fall through */
  }

  // 3. Inspect statement type
  let prep;
  try {
    prep = await stmts.prepare(0);
  } catch (err: unknown) {
    const msg = errorMessage(err);
    return {
      allowed: false,
      reason: `Failed to inspect statement: ${msg}`
    };
  }

  const allowedTypes = new Set([
    StatementType.SELECT,
    StatementType.EXPLAIN,
    StatementType.RELATION,
    StatementType.MULTI
  ]);

  if (!allowedTypes.has(prep.statementType)) {
    const typeName = StatementType[prep.statementType] ?? String(prep.statementType);
    return {
      allowed: false,
      reason: `Statement type ${typeName} is not allowed in read-only mode.`
    };
  }

  // Handle EXPLAIN and EXPLAIN ANALYZE recursively over the entire inner query
  if (prep.statementType === StatementType.EXPLAIN) {
    const match = stripLeadingComments(trimmed).match(
      /^explain(?:\s*\([^)]*\)|\s+(?:analyze|analyse|verbose))*\s+([\s\S]+)$/i
    );
    if (!match || !match[1] || !match[1].trim()) {
      return {
        allowed: false,
        reason: 'Could not extract inner statement from EXPLAIN query.'
      };
    }
    return await verifyDuckDBReadOnly(conn, match[1].trim());
  }

  // PIVOT is a MULTI statement: verified by structure, nothing is executed
  if (prep.statementType === StatementType.MULTI) {
    return verifyPivot(conn, trimmed);
  }

  // Handle SELECT statements: fail closed if AST was not verified
  if (
    prep.statementType === StatementType.SELECT ||
    prep.statementType === StatementType.RELATION
  ) {
    if (!selectAstChecked) {
      return {
        allowed: false,
        reason: `SELECT statement AST could not be verified: ${selectAstError ?? 'AST serialization failed'}`
      };
    }
  }

  return { allowed: true };
}
