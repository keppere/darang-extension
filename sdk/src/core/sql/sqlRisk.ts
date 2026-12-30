import type { DialectId } from '@shared/types/connection.types';
import { tokenize, type Token } from './tokenizer';
import { splitStatements } from './statementSplitter';
import { unwrapExecutableComments, sqlBehindSkippedComments } from './executableComments';
import { getSqlSyntaxCapabilities } from '@core/dialects/sql-syntax/registry';
import { FALLBACK_DIALECT } from '@shared/utils/fallbackDialect';

/**
 * How much damage a statement can do if it runs.
 *
 * - `read`        — returns rows, changes nothing.
 * - `write`       — changes rows or creates objects; reversible with effort.
 * - `destructive` — drops/rewrites schema or data wholesale, or touches an
 *                   unbounded number of rows (UPDATE/DELETE with no WHERE).
 */
export type SqlRisk = 'read' | 'write' | 'destructive';

export interface SqlRiskAssessment {
  risk: SqlRisk;
  /** Uppercased leading keywords of the statements that set the risk level. */
  statements: string[];
  /** Set when an EXPLAIN ANALYZE changes something: it runs the statement to measure it. */
  runsWriteToMeasureIt?: true;
}

const READ_LEADERS = new Set([
  'select',
  'show',
  'describe',
  'desc',
  'explain',
  'analyse',
  'analyze',
  'values',
  'table',
  'from',
  'pivot',
  'unpivot',
  'summarize'
]);

const DESTRUCTIVE_LEADERS = new Set([
  'drop',
  'truncate',
  'alter',
  'rename',
  'grant',
  'revoke',
  'kill',
  'shutdown'
]);

const WRITE_LEADERS = new Set([
  'insert',
  'update',
  'delete',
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
  'checkpoint'
]);

/** Data-modifying keywords that can hide inside a WITH (CTE) statement. */
const MODIFYING_KEYWORDS = new Set(['insert', 'update', 'delete', 'merge', 'replace']);

const RISK_ORDER: Record<SqlRisk, number> = { read: 0, write: 1, destructive: 2 };

/**
 * Significant lowercased token values for a statement, with comments and
 * whitespace dropped. Tokenizing (rather than regexing the raw text) keeps
 * keywords inside string literals and comments from being mistaken for real ones.
 */
function significantTokens(sql: string, dialect: DialectId): string[] {
  return tokenize(sql, dialect)
    .filter(t => t.type !== 'whitespace' && t.type !== 'comment')
    .map(t => t.value.toLowerCase());
}

const DELETE_WHAT_SOURCE_LACKS = ['when', 'not', 'matched', 'by', 'source', 'then', 'delete'];

/**
 * Whether a MERGE has `WHEN NOT MATCHED BY SOURCE THEN DELETE` with no condition: like a DELETE without WHERE, for every
 * row the source lacks.
 */
function deletesWhatSourceLacks(tokens: string[]): boolean {
  return tokens.some((_, at) =>
    DELETE_WHAT_SOURCE_LACKS.every((word, i) => tokens[at + i] === word)
  );
}

const NUMBER_LITERAL = /^[+-]?\d+(\.\d+)?$/;
const STRING_LITERAL = /^n?'(?:[^']|'')*'$/;

function isLiteral(v: string | undefined): boolean {
  return v !== undefined && (NUMBER_LITERAL.test(v) || STRING_LITERAL.test(v));
}

/** One predicate that is true for every row: `1 = 1`, `'a' = 'a'`, `1 <> 0`, `true`. */
function isTautologicalTerm(term: string[]): boolean {
  const t = term.filter(v => v !== '(' && v !== ')');
  if (t.length === 1) return t[0] === 'true' || (NUMBER_LITERAL.test(t[0]) && Number(t[0]) !== 0);
  if (t.length === 2 && t[0] === 'not') return t[1] === 'false' || t[1] === '0';
  // `id = id`: the same bare name on both sides is true for every row that has a value.
  if (t.length === 3 && t[1] === '=' && t[0] === t[2] && /^[a-z_"`[][\w"`\]]*$/i.test(t[0])) {
    return true;
  }
  if (t.length === 3 && isLiteral(t[0]) && isLiteral(t[2])) {
    if (t[1] === '=') return t[0] === t[2];
    if (t[1] === '<>' || t[1] === '!=') return t[0] !== t[2];
  }
  return false;
}

/**
 * Whether a WHERE clause (its tokens, without the keyword) still selects every row: an OR with an
 * always-true term (`id = 1 OR 1 = 1`), or terms that are all always true (`1 = 1 AND 2 = 2`).
 * A clause like that is a DELETE/UPDATE with no real filter, so it is as unbounded as having none.
 */
function whereSelectsEveryRow(clause: string[]): boolean {
  const orTerms: string[][] = [[]];
  for (const v of clause) {
    if (v === 'or') orTerms.push([]);
    else orTerms[orTerms.length - 1].push(v);
  }
  const andTerms = (term: string[]): string[][] => {
    const parts: string[][] = [[]];
    for (const v of term) {
      if (v === 'and') parts.push([]);
      else parts[parts.length - 1].push(v);
    }
    return parts;
  };
  return orTerms.some(or => {
    const ands = andTerms(or);
    return ands.length > 0 && ands.every(isTautologicalTerm);
  });
}

/** Words directly before UPDATE/DELETE that make it a lock clause or an event name, not a statement. */
const MODIFY_NAME_CONTEXT = new Set(['for', 'of', 'after', 'before', 'on', ',', 'grant', 'revoke']);

/**
 * Whether the UPDATE/DELETE at `i` has a WHERE of its own (at its own paren depth) that really
 * filters. A WHERE that sits inside a subquery filters the subquery, not the table being changed.
 * The scan ends at `;` or at the `)` that closes the CTE body the statement sits in.
 */
function isBoundedModification(tokens: string[], i: number): boolean {
  let depth = 0;
  let clause: string[] | null = null;
  for (let j = i + 1; j < tokens.length; j++) {
    const v = tokens[j];
    if (v === ';') break;
    if (v === '(') depth++;
    else if (v === ')') {
      depth--;
      if (depth < 0) break;
    }
    if (clause === null && depth === 0 && v === 'where') {
      clause = [];
      continue;
    }
    if (clause !== null && depth === 0 && v === 'returning') break;
    if (clause !== null) clause.push(v);
  }
  return clause !== null && !whereSelectsEveryRow(clause);
}

/** PRAGMAs that change the database or the engine when given a value. */
const WRITING_PRAGMAS = new Set([
  'journal_mode',
  'synchronous',
  'writable_schema',
  'user_version',
  'application_id',
  'schema_version',
  'wal_checkpoint',
  'locking_mode',
  'secure_delete',
  'trusted_schema',
  'incremental_vacuum',
  'foreign_keys',
  'recursive_triggers',
  'optimize',
  'shrink_memory',
  'wal_autocheckpoint',
  'mmap_size',
  'temp_store',
  'cell_size_check',
  'query_only'
]);

/** Statements and calls that reach the operating system or the server's files. */
function reachesTheMachine(tokens: string[]): string | null {
  const leader = tokens[0];
  if (leader === 'copy' && tokens.includes('program')) return 'COPY … PROGRAM runs a command';
  if (leader === 'do') return 'DO runs an anonymous code block';
  if (leader === 'call') return 'CALL runs a procedure';
  if (leader === 'load') return 'LOAD reads a file into the database';
  if (leader === 'attach') return 'ATTACH opens another database file';
  if (leader === 'pragma') {
    const name = tokens[1] === '.' ? tokens[3] : tokens[1];
    if (tokens.includes('=') || (name && WRITING_PRAGMAS.has(name) && tokens.includes('(')))
      return 'PRAGMA changes the database settings';
  }
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === 'load_file' && tokens[i + 1] === '(') return 'LOAD_FILE reads a file';
    if (tokens[i] === 'into' && (tokens[i + 1] === 'outfile' || tokens[i + 1] === 'dumpfile'))
      return 'INTO OUTFILE writes a file';
  }
  return null;
}

/**
 * What a CREATE makes decides how much it can do. A user, role or login changes who may do what, and a server,
 * plugin, extension or wrapper reaches beyond the database: those are as serious as GRANT, for everyone.
 */
const ACCESS_CREATE_KINDS = new Set([
  'user',
  'role',
  'login',
  'group',
  'extension',
  'language',
  'server',
  'plugin',
  'tablespace',
  'certificate',
  'credential',
  'endpoint',
  'resource',
  'publication',
  'subscription',
  'policy',
  'foreign',
  'wrapper',
  'master',
  'symmetric',
  'asymmetric'
]);

/**
 * Stored code (a function, procedure, trigger or event) runs later, with its definer's rights, on every call or
 * row. Writing one is everyday work in the editor, so it stays a `write` there; the assistant never gets to
 * remember an approval for it (see `SqlRiskOptions`).
 */
const CODE_CREATE_KINDS = new Set([
  'function',
  'procedure',
  'proc',
  'trigger',
  'event',
  'aggregate',
  'operator',
  'assembly',
  'rule',
  'cast',
  'transform'
]);

/** Kinds of object a CREATE can make that are ordinary data definitions: once seen, the scan stops. */
const PLAIN_CREATE_KINDS = new Set([
  'table',
  'view',
  'index',
  'database',
  'schema',
  'sequence',
  'type',
  'domain',
  'collation',
  'statistics',
  'synonym'
]);

/**
 * What the CREATE at `at` makes, when it is a user, role, login, stored code or similar. The words between CREATE
 * and the kind (`OR REPLACE`, `DEFINER = x@y`, `TEMPORARY`, `UNIQUE`) are skipped; the first kind word decides, so
 * a column called `user` inside a CREATE TABLE is never read.
 */
function createKind(tokens: string[], at: number): 'access' | 'code' | null {
  for (let i = at + 1; i < Math.min(tokens.length, at + 16); i++) {
    const t = tokens[i];
    if (t === ';' || t === '(') return null;
    if (PLAIN_CREATE_KINDS.has(t)) return null;
    if (ACCESS_CREATE_KINDS.has(t)) return 'access';
    if (CODE_CREATE_KINDS.has(t)) return 'code';
  }
  return null;
}

/**
 * How the caller wants the statements judged.
 * `storedCodeIsDestructive`: the assistant's approval tier. A remembered ("don't ask again") approval is only ever
 * consulted for `write`, so a statement that stores code must not be one.
 */
export interface SqlRiskOptions {
  storedCodeIsDestructive?: boolean;
}

const createRisk = (kind: 'access' | 'code' | null, opts: SqlRiskOptions): SqlRisk | null =>
  kind === 'access' || (kind === 'code' && opts.storedCodeIsDestructive) ? 'destructive' : null;

/** Server-dialect statements that change access or the server itself, not data or a definition. */
function changesAccessOrServer(tokens: string[], opts: SqlRiskOptions): boolean {
  const [leader, t1, t2] = tokens;
  switch (leader) {
    case 'create':
      return createRisk(createKind(tokens, 0), opts) !== null;
    case 'set':
      return (
        t1 === 'password' ||
        t1 === 'global' ||
        t1 === 'persist' ||
        t1 === 'persist_only' ||
        t1 === 'role' ||
        (t1 === 'default' && t2 === 'role') ||
        (t1 === 'session' && t2 === 'authorization') ||
        (t1 !== undefined && /^@@(global|persist)/.test(t1)) ||
        (t1 === '@' && t2 === '@' && ['global', 'persist', 'persist_only'].includes(tokens[3]))
      );
    case 'install':
    case 'uninstall':
    case 'lock':
    case 'flush':
    case 'reset':
    case 'purge':
    case 'change':
    case 'restart':
    case 'reassign':
    case 'security':
      return true;
    case 'start':
    case 'stop':
      return t1 === 'replica' || t1 === 'slave' || t1 === 'group_replication';
    default:
      return false;
  }
}

const EXPLAIN_LEADERS = new Set(['explain', 'describe', 'desc', 'analyze', 'analyse']);
const EXPLAIN_ANALYZE_NOOP_DML = new Set(['update', 'delete', 'insert']);

/** Where the statement starts that an `EXPLAIN ANALYZE` (or MariaDB's `ANALYZE`) runs; -1 for everything else. */
function measuredStatementStart(tokens: string[], explainAnalyzeRunsDml: boolean): number {
  if (!EXPLAIN_LEADERS.has(tokens[0])) return -1;
  const start = tokens.findIndex(
    t =>
      !EXPLAIN_LEADERS.has(t) &&
      (t === 'with' || READ_LEADERS.has(t) || WRITE_LEADERS.has(t) || DESTRUCTIVE_LEADERS.has(t))
  );
  const options = start === -1 ? tokens : tokens.slice(0, start);
  const analyzeAt = Math.max(options.lastIndexOf('analyze'), options.lastIndexOf('analyse'));
  if (analyzeAt === -1) return -1;
  if (start !== -1) {
    // Where `EXPLAIN ANALYZE UPDATE|DELETE|INSERT` changes nothing, a leading `ANALYZE UPDATE|DELETE|INSERT` still does.
    if (
      !explainAnalyzeRunsDml &&
      tokens[0] !== 'analyze' &&
      tokens[0] !== 'analyse' &&
      EXPLAIN_ANALYZE_NOOP_DML.has(tokens[start])
    ) {
      return -1;
    }
    return start;
  }
  // A statement this does not know is judged from its first word, and so as a write. A bare `ANALYZE t` explains nothing.
  return analyzeAt > 0 && analyzeAt + 1 < tokens.length ? analyzeAt + 1 : -1;
}

/** `CREATE OR REPLACE TABLE` drops the table of that name with its rows. */
function replacesTable(tokens: string[]): boolean {
  if (tokens[0] !== 'create' || tokens[1] !== 'or' || tokens[2] !== 'replace') return false;
  return tokens[tokens[3] === 'temp' || tokens[3] === 'temporary' ? 4 : 3] === 'table';
}

function classifyStatement(tokens: string[], opts: SqlRiskOptions): SqlRisk {
  const leader = tokens[0];
  if (!leader) return 'read';

  if (DESTRUCTIVE_LEADERS.has(leader)) return 'destructive';
  if (reachesTheMachine(tokens)) return 'destructive';
  if (replacesTable(tokens)) return 'destructive';
  if (changesAccessOrServer(tokens, opts)) return 'destructive';

  // An UPDATE or DELETE with no WHERE of its own rewrites the whole table.
  if ((leader === 'update' || leader === 'delete') && !isBoundedModification(tokens, 0)) {
    return 'destructive';
  }

  if (leader === 'merge' && deletesWhatSourceLacks(tokens)) return 'destructive';

  if (WRITE_LEADERS.has(leader)) return 'write';

  // Some engines allow data-modifying CTEs, so a WITH can hide a DELETE.
  // Scan the whole statement and escalate on anything modifying.
  if (leader === 'with') {
    if (tokens.some(t => DESTRUCTIVE_LEADERS.has(t))) return 'destructive';
    let risk: SqlRisk = 'read';
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (!MODIFYING_KEYWORDS.has(t) || MODIFY_NAME_CONTEXT.has(tokens[i - 1])) continue;
      if (tokens[i + 1] === '(' && (t === 'replace' || t === 'update')) continue;
      if ((t === 'update' || t === 'delete') && !isBoundedModification(tokens, i)) {
        return 'destructive';
      }
      risk = 'write';
    }
    return risk;
  }

  if (READ_LEADERS.has(leader)) return 'read';

  // Unrecognised statement: assume it writes rather than assume it is safe.
  return 'write';
}

const TOP_LEVEL_STATEMENT_STARTERS = new Set([
  'select',
  'insert',
  'update',
  'delete',
  'merge',
  'drop',
  'truncate',
  'alter',
  'rename',
  'grant',
  'revoke',
  'create',
  'declare',
  'print',
  'exec',
  'execute',
  'use',
  'go',
  'commit',
  'rollback',
  'show',
  'describe',
  'desc',
  'explain',
  'analyse',
  'analyze',
  'values',
  'table',
  'kill',
  'shutdown',
  'backup',
  'restore',
  'dbcc',
  'checkpoint'
]);

/** Words directly before an INSERT/UPDATE/DELETE that make it an event or privilege name rather
 *  than a statement: `AFTER INSERT, UPDATE`, `INSTEAD OF DELETE`, `FOR UPDATE`, `GRANT UPDATE ON`.
 *  `ON` is handled separately — `SET NOCOUNT ON` can end the line before a real DELETE. */
const DML_NAME_CONTEXT = new Set(['after', 'for', 'of', ',', 'grant', 'revoke', 'deny']);

/** What follows `ON DELETE` / `ON UPDATE` in a foreign-key referential action. */
const FK_ACTION_WORDS = new Set(['cascade', 'no', 'set', 'restrict']);

/** Batch leaders that neither read nor write on their own (control flow, session, variables). */
const NEUTRAL_LEADERS = new Set([
  'if',
  'else',
  'while',
  'begin',
  'end',
  'try',
  'catch',
  'return',
  'break',
  'continue',
  'goto',
  'waitfor',
  'raiserror',
  'throw',
  'open',
  'close',
  'fetch',
  'deallocate',
  'set',
  'save',
  'with'
]);

/** Whether the UPDATE/DELETE at `i` has a WHERE that actually filters rows before its statement ends. */
function hasWhereInStatement(tokens: { type: string; value: string }[], i: number): boolean {
  let depth = 0;
  let clause: string[] | null = null;
  for (let j = i + 1; j < tokens.length; j++) {
    const { type, value } = tokens[j];
    if (value === '(') depth++;
    else if (value === ')') {
      if (depth > 0) depth--;
    }
    if (depth === 0 && value !== '(' && value !== ')') {
      if (value === ';') break;
      if (type === 'keyword' && TOP_LEVEL_STATEMENT_STARTERS.has(value)) break;
      if (clause === null && type === 'keyword' && value === 'where') {
        clause = [];
        continue;
      }
    }
    if (clause !== null) clause.push(value);
  }
  return clause !== null && !whereSelectsEveryRow(clause);
}

/** The text of a string literal token (`N'it''s'` -> `it's`), or null when the token is not one. */
function stringLiteralText(token: { value: string; original: string } | undefined): string | null {
  if (!token) return null;
  const m = /^[Nn]?'((?:[^']|'')*)'$/.exec(token.original);
  return m ? m[1].replace(/''/g, "'") : null;
}

/**
 * The SQL a T-SQL EXEC runs when it is spelled out in the batch: `EXEC('a' + 'b')` (pieces joined) or
 * `EXEC sp_executesql N'…'`. Null for `EXEC proc`, or when the text is built at run time
 * (`EXEC(@sql)`), which the caller already counts as a plain write.
 */
function dynamicSqlText(
  tokens: { type: string; value: string; original: string }[],
  execAt: number
): string | null {
  const next = tokens[execAt + 1];
  if (!next) return null;
  if (next.value === '(') {
    let depth = 0;
    const parts: string[] = [];
    for (let j = execAt + 1; j < tokens.length; j++) {
      const v = tokens[j].value;
      if (v === '(') depth++;
      else if (v === ')') {
        depth--;
        if (depth === 0) break;
      } else {
        const text = stringLiteralText(tokens[j]);
        if (text !== null) parts.push(text);
      }
    }
    return parts.length > 0 ? parts.join('') : null;
  }
  if (next.value === 'sp_executesql') return stringLiteralText(tokens[execAt + 2]);
  return null;
}

/**
 * Risk of one T-SQL batch. Statements need no `;` terminator, so a leader keyword counts anywhere
 * at paren depth 0 (`IF … DROP TABLE t`, `BEGIN TRAN DELETE FROM t COMMIT`). The contexts where
 * such a keyword names something instead of starting a statement are skipped explicitly, so a
 * shape this doesn't know errs towards the higher risk.
 */
function classifyBatch(
  rawTokens: Token[],
  dialect: DialectId,
  opts: SqlRiskOptions
): SqlRiskAssessment {
  let risk: SqlRisk = 'read';
  const statements: string[] = [];
  const raise = (level: SqlRisk, original: string) => {
    if (RISK_ORDER[level] > RISK_ORDER[risk]) risk = level;
    const upper = original.toUpperCase();
    if (!statements.includes(upper)) statements.push(upper);
  };

  const tokens = rawTokens.map(t => ({
    type: t.type,
    value: t.value.toLowerCase(),
    original: t.value
  }));

  const len = tokens.length;
  let parenDepth = 0;
  let inMerge = false;

  for (let i = 0; i < len; i++) {
    const tok = tokens[i];
    const val = tok.value;

    if (val === '(') {
      parenDepth++;
      continue;
    }
    if (val === ')') {
      if (parenDepth > 0) parenDepth--;
      continue;
    }
    if (parenDepth !== 0) continue;
    if (val === ';') {
      inMerge = false;
      continue;
    }

    const prevVal = i > 0 ? tokens[i - 1].value : '';
    const nextVal = i + 1 < len ? tokens[i + 1].value : '';
    const definiteStart = i === 0 || prevVal === ';';

    // A non-keyword is a statement only where one must start (`sp_rename 'a', 'b'` opening the
    // batch). An unrecognised leader is assumed to write.
    if (tok.type !== 'keyword') {
      if (definiteStart && !NEUTRAL_LEADERS.has(val)) raise('write', tok.original);
      continue;
    }

    // `INNER MERGE JOIN` is a join hint, not a MERGE statement.
    if (val === 'merge' && nextVal === 'join') continue;

    if (val === 'merge') {
      inMerge = true;
    } else if (
      TOP_LEVEL_STATEMENT_STARTERS.has(val) &&
      val !== 'update' &&
      val !== 'delete' &&
      val !== 'insert'
    ) {
      inMerge = false;
    }

    // The two leader keywords T-SQL also spells as functions: `REPLACE(s, 'a', 'b')` and a
    // trigger's `UPDATE(col)`. Every other leader followed by `(` is still a statement.
    if (nextVal === '(' && (val === 'replace' || val === 'update')) continue;

    if (DESTRUCTIVE_LEADERS.has(val)) {
      // `CREATE OR ALTER` replaces a definition, like CREATE OR REPLACE: the CREATE makes it a write.
      if (!(val === 'alter' && prevVal === 'or')) raise('destructive', tok.original);
      continue;
    }

    if (val === 'insert' || val === 'update' || val === 'delete') {
      const namesAnEvent =
        DML_NAME_CONTEXT.has(prevVal) || (prevVal === 'on' && FK_ACTION_WORDS.has(nextVal));
      // Inside MERGE, `THEN UPDATE` / `THEN DELETE` / `THEN INSERT` are covered by the MERGE.
      const clause = tokens.slice(Math.max(0, i - 6), i + 1).map(t => t.value);
      if (inMerge && deletesWhatSourceLacks(clause)) {
        raise('destructive', tok.original);
      }
      if (namesAnEvent || inMerge) continue;
      // `UPDATE STATISTICS t` is index maintenance; `UPDATE statistics SET …` is a table.
      const isUpdateStatistics =
        val === 'update' && nextVal === 'statistics' && tokens[i + 2]?.value !== 'set';
      if (val === 'insert' || isUpdateStatistics) {
        raise('write', tok.original);
      } else {
        raise(hasWhereInStatement(tokens, i) ? 'write' : 'destructive', tok.original);
      }
      continue;
    }

    if (WRITE_LEADERS.has(val)) {
      raise(
        (val === 'create' &&
          createRisk(
            createKind(
              tokens.map(t => t.value),
              i
            ),
            opts
          )) ||
          'write',
        tok.original
      );
      // EXEC('DROP TABLE t') / EXEC sp_executesql N'…': the statement is inside a string, so judge that text.
      if (val === 'exec' || val === 'execute') {
        // xp_cmdshell, sp_configure, sp_OA*: the OS or the server's own settings. `master..xp_x` and
        // `master.dbo.xp_x` put the name a few tokens in, so look at the words up to the arguments.
        for (let k = i + 1; k < Math.min(len, i + 8); k++) {
          const word = tokens[k].value;
          if (word === ';' || word === '(' || tokens[k].type === 'literal') break;
          if (
            /^(xp_|sp_configure$|sp_oa|sp_addlinkedserver$|sp_addextendedproc$|sp_makewebtask$)/.test(
              word
            )
          ) {
            raise('destructive', tok.original);
            break;
          }
        }
        const inner = dynamicSqlText(tokens, i);
        if (inner) {
          const innerAssessment = assessSqlRisk(inner, dialect, opts);
          if (RISK_ORDER[innerAssessment.risk] > RISK_ORDER[risk]) {
            for (const label of innerAssessment.statements) raise(innerAssessment.risk, label);
          }
        }
      }
      continue;
    }

    if (
      definiteStart &&
      !TOP_LEVEL_STATEMENT_STARTERS.has(val) &&
      !READ_LEADERS.has(val) &&
      !NEUTRAL_LEADERS.has(val)
    ) {
      raise('write', tok.original);
    }
  }

  return { risk, statements };
}

/**
 * Assess the worst thing a SQL script can do. Multi-statement scripts take the
 * highest risk of any statement in them. A server may run an executable comment or leave it out, and the comment can end
 * in another place for each, so both readings count and the worse one is the answer.
 */
export function assessSqlRisk(
  sql: string,
  dialect: DialectId = FALLBACK_DIALECT,
  opts: SqlRiskOptions = {}
): SqlRiskAssessment {
  const run = assessReading(unwrapExecutableComments(sql, dialect), dialect, opts);
  const skippedSql = sqlBehindSkippedComments(sql, dialect);
  if (skippedSql === undefined) return run;
  const skipped = assessReading(skippedSql, dialect, opts);
  return RISK_ORDER[skipped.risk] > RISK_ORDER[run.risk] ? skipped : run;
}

function assessReading(sql: string, dialect: DialectId, opts: SqlRiskOptions): SqlRiskAssessment {
  let risk: SqlRisk = 'read';
  let runsWriteToMeasureIt = false;
  const statements: string[] = [];
  const caps = getSqlSyntaxCapabilities(dialect);

  if (caps.batchSeparator === 'go') {
    for (const batch of splitStatements(sql, dialect)) {
      const tokens = tokenize(batch, dialect).filter(
        t => t.type !== 'whitespace' && t.type !== 'comment'
      );
      const batchResult = classifyBatch(tokens, dialect, opts);
      if (RISK_ORDER[batchResult.risk] > RISK_ORDER[risk]) {
        risk = batchResult.risk;
      }
      for (const s of batchResult.statements) {
        if (!statements.includes(s)) statements.push(s);
      }
    }
    return { risk, statements };
  }

  for (const statement of splitStatements(sql, dialect)) {
    // Tokenize each statement exactly once — classification and the leader-keyword
    // label both read from the same token list.
    const tokens = significantTokens(statement, dialect);
    const measuredAt = measuredStatementStart(tokens, caps.explainAnalyzeRunsDml);
    const isMeasured = measuredAt > 0;
    const statementRisk = classifyStatement(isMeasured ? tokens.slice(measuredAt) : tokens, opts);
    if (statementRisk === 'read') continue;

    if (isMeasured) runsWriteToMeasureIt = true;
    const leader = isMeasured
      ? `EXPLAIN ANALYZE ${tokens[measuredAt].toUpperCase()}`
      : tokens[0]?.toUpperCase();
    if (leader && !statements.includes(leader)) statements.push(leader);

    if (RISK_ORDER[statementRisk] > RISK_ORDER[risk]) risk = statementRisk;
  }

  return { risk, statements, ...(runsWriteToMeasureIt ? { runsWriteToMeasureIt } : {}) };
}
