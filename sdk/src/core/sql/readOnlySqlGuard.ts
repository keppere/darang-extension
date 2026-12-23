import type { DialectId } from '@shared/types/connection.types';
import { tokenize, type Token } from './tokenizer';
import { splitStatements } from './statementSplitter';
import { assessSqlRisk } from './sqlRisk';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import type { FileAccessRules } from '@core/dialects/sql-syntax/types';

export type ReadOnlyProfile = 'strict-single' | 'widget';

export interface ReadOnlyVerdict {
  allowed: boolean;
  /** Short, user-facing sentence when `allowed` is false. */
  reason?: string;
}

/**
 * Functions that read the server's filesystem, reach the network from the DB
 * server, run shell commands, evaluate dynamic SQL, mutate session/backend state,
 * stall the connection, or modify sequences/locks.
 * Neither AI automatic execution nor chart widgets may run any of these.
 */
export const DANGEROUS_FUNCTIONS = new Set([
  // Backend & config control
  'pg_terminate_backend',
  'pg_cancel_backend',
  'pg_reload_conf',
  'pg_rotate_logfile',
  'pg_switch_wal',
  'set_config',

  // Advisory locks
  'pg_advisory_lock',
  'pg_advisory_xact_lock',
  'pg_advisory_lock_shared',
  'pg_advisory_xact_lock_shared',
  'pg_advisory_unlock',
  'pg_advisory_unlock_all',
  'pg_try_advisory_lock',
  'pg_try_advisory_xact_lock',
  'pg_try_advisory_lock_shared',
  'pg_try_advisory_xact_lock_shared',

  // Sequences
  'nextval',
  'setval',

  // Large objects
  'lo_import',
  'lo_export',
  'lo_get',
  'lo_put',
  'lo_unlink',
  'lo_from_bytea',

  // Filesystem
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
  'pg_ls_logdir',
  'pg_ls_waldir',
  'pg_ls_tmpdir',
  'pg_ls_archive_statusdir',
  'pg_stat_file',
  'pg_logdir_ls',

  // Dynamic SQL evaluation
  'query_to_xml',
  'query_to_xmlschema',
  'query_to_xml_and_xmlschema',
  'cursor_to_xml',

  // Network / SSRF (dblink, postgres_fdw helpers)
  'dblink',
  'dblink_connect',
  'dblink_connect_u',
  'dblink_exec',
  'dblink_open',
  'dblink_send_query',
  'dblink_get_result',

  // Statistics, notifications, large objects (more names are caught by prefix below)
  'pg_stat_reset',
  'pg_stat_reset_shared',
  'pg_stat_reset_single_table_counters',
  'pg_stat_reset_single_function_counters',
  'pg_notify',
  'lo_create',
  'lo_creat',
  'lo_open',
  'lo_write',
  'lowrite',

  // Timing / DoS / OS-program execution
  'pg_sleep',
  'pg_sleep_for',
  'pg_sleep_until',
  'pg_execute_server_program',

  // OS-command extensions
  'sys_exec',
  'sys_eval',

  // Server locks, files, timing
  'get_lock',
  'release_lock',
  'release_all_locks',
  'load_file',
  'sleep',
  'benchmark',
  'lines_terminated_by',

  // File engines (built-ins + common extensions)
  'readfile',
  'writefile',
  'load_extension',

  // SQL Server
  'xp_cmdshell',
  'sp_executesql',
  'xp_dirtree',
  'xp_fileexist',
  'xp_readerrorlog',
  'sp_oacreate',
  'sp_oamethod',
  'openrowset',
  'opendatasource',
  'openquery'
]);

/** Families of functions refused by prefix, so a name the list above forgot is still caught. */
const DANGEROUS_FUNCTION_PREFIXES = [
  'dblink',
  'pg_advisory',
  'pg_stat_reset',
  'pg_replication_slot'
];

/** Whether a (bare, lowercase) function name is on the list or in a refused family. */
function isDangerousFunction(name: string): boolean {
  return DANGEROUS_FUNCTIONS.has(name) || DANGEROUS_FUNCTION_PREFIXES.some(p => name.startsWith(p));
}

// Dialects with `executableComments` run the text of a slash-star-bang comment (and the M-bang form) as SQL. The
// tokenizer sees a comment, so a function hidden in one would pass every check below.
const EXECUTABLE_COMMENT = /\/\*\s*(?:m)?!/i;

function hasExecutableComment(sql: string, dialect: DialectId): boolean {
  return getSqlSyntaxCapabilities(dialect).executableComments && EXECUTABLE_COMMENT.test(sql);
}

const EXECUTABLE_COMMENT_REASON =
  'This query was not run — an executable comment (/*! … */) can hide code and is not allowed in read-only execution.';

/** Statement/clause keywords indicating data or schema mutation. */
const MUTATING_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'GRANT',
  'REVOKE',
  'REPLACE',
  'MERGE',
  'CALL',
  'EXEC',
  'EXECUTE',
  'LOCK',
  'UNLOCK',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'COPY',
  'VACUUM',
  'REINDEX',
  'INTO'
]);

/** Known SQL statement starters (read, write, DDL, administrative, control flow). */
const KNOWN_STATEMENT_STARTERS = new Set([
  // Read
  'select',
  'with',
  'show',
  'explain',
  'describe',
  'desc',
  'analyse',
  'analyze',
  'values',
  'table',
  'pragma',
  'from',
  'pivot',
  'unpivot',
  'summarize',

  // Write & destructive DDL/DML
  'insert',
  'update',
  'delete',
  'drop',
  'truncate',
  'alter',
  'rename',
  'grant',
  'revoke',
  'kill',
  'shutdown',
  'merge',
  'replace',
  'upsert',
  'create',
  'copy',
  'call',
  'do',
  'comment',
  'exec',
  'execute',
  'backup',
  'restore',
  'dbcc',
  'checkpoint',
  'lock',
  'unlock',
  'attach',
  'detach',
  'vacuum',
  'reindex',
  'commit',
  'rollback',
  'begin',
  'start',
  'declare',
  'set',
  'use',
  'go',
  'load',
  'handler',
  'flush',
  'reset',
  'purge',
  'optimize',
  'repair',
  'check',
  'checksum',
  'binlog',
  'install',
  'uninstall'
]);

/** Read-only PRAGMAs allowed in chart widgets (file engines). */
const READ_ONLY_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'table_list',
  'index_list',
  'index_info',
  'index_xinfo',
  'foreign_key_list',
  'database_list',
  'collation_list',
  'function_list',
  'module_list',
  'pragma_list',
  'user_version',
  'schema_version',
  'page_count',
  'page_size',
  'freelist_count',
  'compile_options',
  'encoding'
]);

/**
 * Read-only PRAGMAs that take a table or index name in parentheses. Every other PRAGMA in the
 * allowlist is a scalar: `PRAGMA user_version(5)` is the same as `PRAGMA user_version = 5`.
 */
const PRAGMAS_WITH_ARGUMENT = new Set([
  'table_info',
  'table_xinfo',
  'table_list',
  'index_list',
  'index_info',
  'index_xinfo',
  'foreign_key_list'
]);

const INTO_FILE_RE = /\bINTO\s+(OUT|DUMP)FILE\b/i;

/** Lowercase and strip one layer of identifier quoting: "x", 'x', `x`, [x]. */
function bareName(value: string): string {
  return value.toLowerCase().replace(/^["'`[]|["'`\]]$/g, '');
}

/** Check if a token stream contains calls to dangerous functions. */
function findDangerousFunction(tokens: Token[]): string | null {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'literal' || t.type === 'comment') continue;

    // Normal call: fn(
    if (tokens[i + 1]?.value === '(') {
      const fn = bareName(t.value);
      if (isDangerousFunction(fn)) return fn;
    }

    // Bracket-quoted call in dialects where brackets are separate tokens: [fn](
    if (
      t.value === '[' &&
      tokens[i + 1] &&
      tokens[i + 2]?.value === ']' &&
      tokens[i + 3]?.value === '('
    ) {
      const fn = bareName(tokens[i + 1].value);
      if (isDangerousFunction(fn)) return fn;
    }
  }
  return null;
}

/** Words after which file-access engines read a table reference, where a quoted name may be a replacement scan. */
const TABLE_REFERENCE_LEADERS = new Set([
  'from',
  'join',
  'describe',
  'desc',
  'summarize',
  'table',
  'pivot',
  'unpivot'
]);
/** Clause words that end a FROM list, so a later comma is no longer a table separator. */
const FROM_LIST_ENDERS = new Set([
  'select',
  'where',
  'group',
  'having',
  'order',
  'limit',
  'offset',
  'qualify',
  'window',
  'on',
  'using',
  'union',
  'intersect',
  'except',
  'returning',
  'set'
]);
const PATH_NAME_RE = /[/\\*?[\]]|:\/\/|\.[a-zA-Z0-9]{1,8}$/i;

function isRefusedFunction(name: string, rules: FileAccessRules): boolean {
  return (
    rules.functions.includes(name) ||
    rules.functionPrefixes.some(p => name.startsWith(p)) ||
    rules.functionSuffixes.some(s => name.endsWith(s))
  );
}

function isTableReferencePath(tok: Token, rules: FileAccessRules): boolean {
  if (tok.type === 'literal') return rules.stringLiteralTable && /^[a-z]?['$]/i.test(tok.value);
  return tok.value.startsWith('"') && PATH_NAME_RE.test(bareName(tok.value));
}

/**
 * Names what a statement reads from outside the database for an engine that sets `fileAccess`:
 * a file or network reader called as a function, or a path used as a table
 * (`FROM 'data.csv'`, `FROM "s3://b/k.parquet"`). Null for every other engine or a clean statement.
 */
function findFileAccess(tokens: Token[], dialect: DialectId): string | null {
  const rules = getSqlSyntaxCapabilities(dialect).fileAccess;
  if (!rules) return null;

  // Per paren depth: whether the current clause is a FROM list (so `,` separates tables).
  const inFromList: boolean[] = [false];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.value === '(') {
      inFromList.push(false);
      continue;
    }
    if (t.value === ')') {
      if (inFromList.length > 1) inFromList.pop();
      continue;
    }
    if (t.type === 'comment') continue;

    const depth = inFromList.length - 1;
    const word = t.type === 'keyword' || t.type === 'identifier' ? bareName(t.value) : '';

    if (word && tokens[i + 1]?.value === '(' && isRefusedFunction(word, rules)) {
      return `${word}()`;
    }
    if (word === 'from' || word === 'join') inFromList[depth] = true;
    else if (FROM_LIST_ENDERS.has(word)) inFromList[depth] = false;

    const startsTableReference =
      TABLE_REFERENCE_LEADERS.has(word) || (t.value === ',' && inFromList[depth]);
    if (startsTableReference) {
      let j = i + 1;
      while (j < tokens.length && tokens[j].value === '(') {
        j++;
      }
      const target = tokens[j];
      if (target && isTableReferencePath(target, rules)) {
        return `a file path used as a table (${target.value.slice(0, 40)})`;
      }
    }
  }
  return null;
}

/** Check for top-level (paren depth 0) INTO in a statement that starts with SELECT or WITH. */
function hasTopLevelSelectInto(tokens: Token[]): boolean {
  let inSelectOrWith = false;
  let parenDepth = 0;

  for (const tok of tokens) {
    if (tok.value === '(') {
      parenDepth++;
      continue;
    }
    if (tok.value === ')') {
      if (parenDepth > 0) parenDepth--;
      continue;
    }

    if (parenDepth === 0) {
      const val = tok.value.toLowerCase();
      if (tok.type === 'keyword' || tok.type === 'identifier') {
        if (val === 'select' || val === 'with') {
          inSelectOrWith = true;
        } else if (
          val === 'insert' ||
          val === 'update' ||
          val === 'delete' ||
          val === 'create' ||
          val === 'drop' ||
          val === 'alter'
        ) {
          inSelectOrWith = false;
        }

        if (inSelectOrWith && val === 'into') {
          return true;
        }
      }

      if (tok.value === ';') {
        inSelectOrWith = false;
      }
    }
  }

  return false;
}

/** Assesses one single statement (or batch for T-SQL) for the 'widget' profile. */
function assessSingleWidgetStatement(statement: string, dialect: DialectId): ReadOnlyVerdict {
  if (hasExecutableComment(statement, dialect)) {
    return {
      allowed: false,
      reason:
        'This widget contains an executable comment (/*! … */), which is not allowed in a widget.'
    };
  }
  const rawTokens = tokenize(statement, dialect);
  const tokens = rawTokens.filter(t => t.type !== 'whitespace' && t.type !== 'comment');

  if (tokens.length === 0) {
    return { allowed: true };
  }

  // 1. Dangerous side-effecting or abusive functions
  const dangerousFn = findDangerousFunction(tokens);
  if (dangerousFn) {
    return {
      allowed: false,
      reason: `This widget calls ${dangerousFn}(), which is not allowed in a widget.`
    };
  }

  const fileAccess = findFileAccess(tokens, dialect);
  if (fileAccess) {
    return {
      allowed: false,
      reason: `This widget reads ${fileAccess}, which is not allowed in a widget.`
    };
  }

  const leader = tokens[0].value.toLowerCase();

  // 2. PRAGMA statements (file engines)
  if (leader === 'pragma') {
    const hasAssignment = tokens.some(
      t => t.type === 'operator' && (t.value === '=' || t.value === '==')
    );
    let pragmaName = '';
    if (tokens[1]) {
      if (tokens[2]?.value === '.' && tokens[3]) {
        pragmaName = bareName(tokens[3].value);
      } else {
        pragmaName = bareName(tokens[1].value);
      }
    }

    if (hasAssignment) {
      return {
        allowed: false,
        reason: `Widgets can only run read-only queries. PRAGMA ${pragmaName || 'statement'} with assignment is not allowed.`
      };
    }

    if (READ_ONLY_PRAGMAS.has(pragmaName)) {
      const hasArgument = tokens.some(t => t.value === '(');
      if (hasArgument && !PRAGMAS_WITH_ARGUMENT.has(pragmaName)) {
        return {
          allowed: false,
          reason: `Widgets can only run read-only queries. PRAGMA ${pragmaName} with a value changes the database.`
        };
      }
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: `Widgets can only run read-only queries. PRAGMA ${pragmaName || 'statement'} is not in the read-only allowlist.`
    };
  }

  // 3. EXPLAIN statements: locate the inner statement and assess it
  if (leader === 'explain') {
    let i = 1;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok.value === '(') {
        let depth = 1;
        i++;
        while (i < tokens.length && depth > 0) {
          if (tokens[i].value === '(') depth++;
          else if (tokens[i].value === ')') depth--;
          i++;
        }
        continue;
      }

      const val = tok.value.toLowerCase();
      if (val === 'query' && tokens[i + 1]?.value.toLowerCase() === 'plan') {
        i += 2;
        continue;
      }
      if (
        val === 'analyze' ||
        val === 'analyse' ||
        val === 'verbose' ||
        val === 'extended' ||
        val === 'partitions'
      ) {
        i++;
        continue;
      }
      if (val === 'format') {
        i++;
        if (tokens[i]?.value === '=') {
          i++;
        }
        if (
          i < tokens.length &&
          (tokens[i].type === 'identifier' ||
            tokens[i].type === 'keyword' ||
            tokens[i].type === 'literal')
        ) {
          i++;
        }
        continue;
      }
      break;
    }

    if (i >= tokens.length) {
      return {
        allowed: false,
        reason:
          'Widgets can only run read-only queries. Unable to find the statement being explained.'
      };
    }

    const innerSql = statement.slice(tokens[i].start);
    return assessSingleWidgetStatement(innerSql, dialect);
  }

  // 4. SELECT ... INTO forms
  if (hasTopLevelSelectInto(tokens)) {
    return {
      allowed: false,
      reason:
        'Widgets can only run read-only queries. SELECT ... INTO creates a table or writes a file.'
    };
  }

  // 5. Fallback to assessSqlRisk
  const riskAssessment = assessSqlRisk(statement, dialect);
  if (riskAssessment.risk !== 'read') {
    if (!KNOWN_STATEMENT_STARTERS.has(leader)) {
      const rawFirstWord = tokens[0]?.value.toUpperCase() || '';
      return {
        allowed: false,
        reason: `The statement must start with SELECT, WITH, SHOW, EXPLAIN, DESCRIBE or VALUES; it starts with ${rawFirstWord}.`
      };
    }

    if (leader === 'with') {
      const writingTok = tokens.find(
        (t, idx) =>
          (t.type === 'keyword' || t.type === 'identifier') &&
          MUTATING_KEYWORDS.has(t.value.toUpperCase()) &&
          t.value.toUpperCase() !== 'INTO' &&
          t.value.toUpperCase() !== 'PRAGMA' &&
          tokens[idx + 1]?.value !== '('
      );
      if (writingTok) {
        return {
          allowed: false,
          reason: `Widgets can only run read-only queries. This one contains ${writingTok.value.toUpperCase()}.`
        };
      }
    }

    const stmts = riskAssessment.statements;
    const stmtLeader = stmts.length > 0 ? stmts[0] : undefined;
    return {
      allowed: false,
      reason: stmtLeader
        ? `Widgets can only run read-only queries. This one contains ${stmtLeader}.`
        : 'Widgets can only run read-only queries.'
    };
  }

  return { allowed: true };
}

/** Assesses a statement under the 'strict-single' profile (AI queries). */
function assessStrictSingle(sql: string, dialect: DialectId): ReadOnlyVerdict {
  if (hasExecutableComment(sql, dialect))
    return { allowed: false, reason: EXECUTABLE_COMMENT_REASON };
  const trimmed = sql.trim().replace(/;\s*$/, '');
  if (!trimmed) {
    return {
      allowed: false,
      reason: 'This query was not run — query cannot be empty.'
    };
  }

  // Semicolon in the statement body indicates multiple statements
  if (trimmed.includes(';')) {
    return {
      allowed: false,
      reason:
        'This query was not run — only a single statement is allowed (no multiple statements or semicolons).'
    };
  }

  // Multiple statements / batches (e.g. T-SQL GO batches)
  const statements = splitStatements(sql, dialect);
  if (statements.length > 1) {
    return {
      allowed: false,
      reason: 'This query was not run — multiple statements are not allowed.'
    };
  }

  if (INTO_FILE_RE.test(trimmed)) {
    return {
      allowed: false,
      reason: 'This query was not run — SELECT ... INTO OUTFILE / DUMPFILE is not allowed.'
    };
  }

  const rawTokens = tokenize(trimmed, dialect);
  const tokens = rawTokens.filter(t => t.type !== 'whitespace' && t.type !== 'comment');

  if (tokens.length === 0) {
    return {
      allowed: false,
      reason: 'This query was not run — no executable SQL found.'
    };
  }

  const caps = getSqlSyntaxCapabilities(dialect);
  const allowedStarters = caps.readOnlyStarters ?? ['select', 'with'];
  const first = tokens[0];
  const firstVal = first.value.toLowerCase();
  if (
    (first.type !== 'keyword' && first.type !== 'identifier') ||
    !allowedStarters.includes(firstVal)
  ) {
    return {
      allowed: false,
      reason:
        'This query was not run — only a single read-only SELECT/WITH statement can be run this way.'
    };
  }

  // EXPLAIN statements: assess the inner statement being explained
  if (firstVal === 'explain') {
    let i = 1;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok.value === '(') {
        let depth = 1;
        i++;
        while (i < tokens.length && depth > 0) {
          if (tokens[i].value === '(') depth++;
          else if (tokens[i].value === ')') depth--;
          i++;
        }
        continue;
      }
      const val = tok.value.toLowerCase();
      if (val === 'query' && tokens[i + 1]?.value.toLowerCase() === 'plan') {
        i += 2;
        continue;
      }
      if (
        val === 'analyze' ||
        val === 'analyse' ||
        val === 'verbose' ||
        val === 'extended' ||
        val === 'partitions'
      ) {
        i++;
        continue;
      }
      if (val === 'format') {
        i++;
        if (tokens[i]?.value === '=') i++;
        if (
          i < tokens.length &&
          (tokens[i].type === 'identifier' ||
            tokens[i].type === 'keyword' ||
            tokens[i].type === 'literal')
        ) {
          i++;
        }
        continue;
      }
      break;
    }

    if (i >= tokens.length) {
      return {
        allowed: false,
        reason: 'This query was not run — unable to find the statement being explained.'
      };
    }

    const innerSql = trimmed.slice(tokens[i].start);
    return assessStrictSingle(innerSql, dialect);
  }

  // Dangerous functions check
  const dangerousFn = findDangerousFunction(tokens);
  if (dangerousFn) {
    return {
      allowed: false,
      reason: `This query was not run — calling ${dangerousFn}() is not allowed in read-only execution.`
    };
  }

  const fileAccess = findFileAccess(tokens, dialect);
  if (fileAccess) {
    return {
      allowed: false,
      reason: `This query was not run — reading ${fileAccess} is not allowed in read-only execution.`
    };
  }

  // Mutating keywords and bracketed calls check
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'literal' || t.type === 'comment') continue;

    const name = bareName(t.value);

    // `FOR SHARE` / `FOR KEY SHARE` take row locks like `FOR UPDATE` (which MUTATING_KEYWORDS
    // already rejects): a "read" that blocks writers for as long as the connection holds it.
    // `FOR JSON` / `FOR XML` and `SUBSTRING(x FROM 1 FOR 2)` are unaffected.
    if (name === 'for' && tokens[i + 1] && tokens[i + 1].type !== 'literal') {
      const after = bareName(tokens[i + 1].value);
      const afterNext = tokens[i + 2] ? bareName(tokens[i + 2].value) : '';
      if (after === 'share' || (after === 'key' && afterNext === 'share')) {
        return {
          allowed: false,
          reason:
            'This query was not run — SELECT ... FOR SHARE takes row locks and is not allowed in read-only execution.'
        };
      }
    }
    const next = tokens[i + 1]?.value;
    const isCall = next === '(' || (next === ']' && tokens[i + 2]?.value === '(');

    if (!isCall && (t.type === 'keyword' || t.type === 'identifier')) {
      if (MUTATING_KEYWORDS.has(name.toUpperCase())) {
        return {
          allowed: false,
          reason: `This query was not run — mutating keyword "${name.toUpperCase()}" is not allowed.`
        };
      }
    }

    if (isCall && isDangerousFunction(name)) {
      return {
        allowed: false,
        reason: `This query was not run — calling ${name}() is not allowed in read-only execution.`
      };
    }
  }

  // Top-level SELECT ... INTO check
  if (hasTopLevelSelectInto(tokens)) {
    return {
      allowed: false,
      reason: 'This query was not run — SELECT ... INTO creates a table or writes a file.'
    };
  }

  // Risk assessment check
  const riskAssessment = assessSqlRisk(trimmed, dialect);
  if (riskAssessment.risk !== 'read') {
    const stmts = riskAssessment.statements;
    const stmtLeader = stmts.length > 0 ? stmts[0] : undefined;
    return {
      allowed: false,
      reason: stmtLeader
        ? `This query was not run — query contains ${stmtLeader}.`
        : 'This query was not run — query is not read-only.'
    };
  }

  return { allowed: true };
}

/**
 * Assesses whether a SQL query is read-only under the specified profile:
 * - `strict-single`: Exactly one statement, leader SELECT or WITH, no semicolons, no mutating keywords,
 *   no dangerous functions, no SELECT INTO, risk classification must be 'read'. (AI mid-turn execution)
 * - `widget`: Multi-statement support, EXPLAIN allowed, safe PRAGMA allowlist allowed, no dangerous
 *   functions, no SELECT INTO, risk classification must be 'read'. (Chart widgets)
 */
export function assessReadOnlySql(
  sql: string,
  dialect: DialectId,
  profile: ReadOnlyProfile
): ReadOnlyVerdict {
  if (profile === 'strict-single') {
    return assessStrictSingle(sql, dialect);
  }

  // Widget profile
  if (!sql.trim()) {
    return { allowed: true };
  }

  const statements = splitStatements(sql, dialect);
  if (statements.length === 0) {
    return { allowed: true };
  }

  for (const statement of statements) {
    const verdict = assessSingleWidgetStatement(statement, dialect);
    if (!verdict.allowed) {
      return verdict;
    }
  }

  return { allowed: true };
}
