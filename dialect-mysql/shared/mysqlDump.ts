import { hasPlainBackslash, quoteMysqlText } from './mysqlIdent';

/**
 * Removes `DEFINER = ...` clauses and `/*!50017 DEFINER = ... * /` comments from
 * MySQL DDL statements (views, triggers, procedures, functions, events).
 *
 * Handles quoted identifiers with doubled backticks/quotes, CURRENT_USER,
 * and odd hostnames.
 */
export function stripDefinerClause(sql: string): string {
  // Only the FIRST clause is the DDL header's: the body of a routine, trigger or event may hold the same text in a
  // string literal or comment, and that is user code that must not change.
  // 1. Comment form: /*!50017 DEFINER=`user`@`host`*/
  const commentForm = /\/\*!\d+\s+DEFINER\s*=\s*(?:(?!\*\/)[\s\S])*?\*\/\s*/i;
  if (commentForm.test(sql)) return sql.replace(commentForm, '');

  // 2. Standard DEFINER = <user_or_current_user>
  // User part: CURRENT_USER, CURRENT_USER(), `...` (doubled backtick), '...' (doubled quote), or unquoted
  // Host part: `...`, '...', or unquoted
  const definerRegex =
    /\bDEFINER\s*=\s*(?:CURRENT_USER(?:\(\))?|(?:`(?:\`\`|[^`])+`|'(?:''|[^'])*'|[^\s@`']+)\s*@\s*(?:`(?:\`\`|[^`])+`|'(?:''|[^'])*'|[^\s\(\);`']+))[ \t]*/i;

  return sql.replace(definerRegex, '');
}

/**
 * Quotes unquoted user@host in a MySQL DEFINER clause (e.g. `root@%` -> `` `root`@`%` ``)
 * so that servers like MariaDB don't reject characters like `%` as syntax errors.
 */
export function formatMysqlDefiner(definer?: string | null): string {
  if (!definer) return '';
  const trimmed = definer.trim();
  if (!trimmed) return '';
  if (/^current_user(?:\(\))?$/i.test(trimmed)) return 'CURRENT_USER';

  /** One quoted part -> its text (doubled quotes undone); a bare part is its own text. */
  const unquote = (part: string): string => {
    const p = part.trim();
    for (const q of ['`', "'", '"']) {
      if (p.length >= 2 && p.startsWith(q) && p.endsWith(q)) {
        return p
          .slice(1, -1)
          .split(q + q)
          .join(q);
      }
    }
    return p;
  };
  const quote = (text: string): string => `\`${text.replace(/`/g, '``')}\``;

  // The host is what follows the last '@' that is outside a quoted user part.
  let splitAt = -1;
  let inQuote: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inQuote) {
      if (ch === inQuote) {
        if (trimmed[i + 1] === inQuote) i++;
        else inQuote = null;
      }
    } else if (ch === '`' || ch === "'" || ch === '"') {
      inQuote = ch;
    } else if (ch === '@') {
      splitAt = i;
    }
  }
  if (splitAt === -1) {
    // No host at all: a single account name, quoted whole rather than passed through raw.
    return quote(unquote(trimmed));
  }
  const user = unquote(trimmed.slice(0, splitAt));
  const host = unquote(trimmed.slice(splitAt + 1));
  return `${quote(user)}@${quote(host)}`;
}

/** The modes that MySQL and MariaDB both know in every version that a dump is loaded into. */
const SHARED_SQL_MODES = new Set(
  (
    'ALLOW_INVALID_DATES ANSI ANSI_QUOTES ERROR_FOR_DIVISION_BY_ZERO HIGH_NOT_PRECEDENCE IGNORE_SPACE ' +
    'NO_AUTO_VALUE_ON_ZERO NO_BACKSLASH_ESCAPES NO_DIR_IN_CREATE NO_ENGINE_SUBSTITUTION NO_UNSIGNED_SUBTRACTION ' +
    'NO_ZERO_DATE NO_ZERO_IN_DATE ONLY_FULL_GROUP_BY PAD_CHAR_TO_FULL_LENGTH PIPES_AS_CONCAT REAL_AS_FLOAT ' +
    'STRICT_ALL_TABLES STRICT_TRANS_TABLES TRADITIONAL'
  ).split(' ')
);

/**
 * `create` under the `sql_mode` its body has to run under, which the server keeps with it: the one of the dump would change
 * what a routine does. A mode that one of MySQL and MariaDB does not know is in a comment that only the other reads, or the
 * server would refuse all of them.
 */
export function underSqlMode(create: string, sqlMode: string | undefined): string {
  if (sqlMode === undefined) return create;
  const modes = sqlMode.split(',').filter(Boolean);
  const shared = modes.filter(mode => SHARED_SQL_MODES.has(mode));
  const others = modes
    .filter(mode => !SHARED_SQL_MODES.has(mode))
    .map(mode => `/*${mode === 'TIME_TRUNCATE_FRACTIONAL' ? '!80000' : 'M!'} , ',${mode}' */`);
  const value =
    others.length > 0
      ? `CONCAT('${shared.join(',')}' ${others.join(' ')})`
      : `'${shared.join(',')}'`;
  return (
    `SET @darang_dump_mode = @@sql_mode;\nSET sql_mode = ${value};\n` +
    `${create.trimEnd()}\nSET sql_mode = @darang_dump_mode;\n`
  );
}

export interface MysqlEventDumpDefinition {
  name: string;
  body: string;
  type?: string;
  status?: string;
  execute_at?: string;
  interval_value?: string;
  interval_field?: string;
  starts?: string;
  ends?: string;
  timezone?: string;
  onCompletion?: string;
  comment?: string;
  definer?: string;
  sqlMode?: string;
}

const SQL_STRING_CONTROL: Record<string, string> = {
  '\0': '\\0',
  '\n': '\\n',
  '\r': '\\r',
  '\x1a': '\\Z'
};
const sqlString = (v: string, sqlMode?: string) =>
  hasPlainBackslash(sqlMode)
    ? quoteMysqlText(v, sqlMode)
    : `'${v
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "''")
        // eslint-disable-next-line no-control-regex -- the control characters are exactly what is being escaped
        .replace(/[\0\n\r\x1a]/g, c => SQL_STRING_CONTROL[c])}'`;

/**
 * `CREATE EVENT` for a dump. Unqualified name (the dump loads into whichever database is selected), the full
 * schedule including STARTS/ENDS, and the event's own time zone: the schedule times are wall-clock values in
 * that zone, and a dump header sets `time_zone = '+00:00'`, so the zone is restored around the statement
 * (as mysqldump does) or the event would fire at another instant.
 */
export function buildMysqlEventDdl(ev: MysqlEventDumpDefinition): string {
  let schedule = '';
  if (ev.type === 'ONE TIME' && ev.execute_at) {
    schedule = `AT ${sqlString(ev.execute_at)}`;
  } else if (ev.type === 'RECURRING' && ev.interval_value && ev.interval_field) {
    schedule = `EVERY ${ev.interval_value} ${ev.interval_field}`;
    if (ev.starts) schedule += ` STARTS ${sqlString(ev.starts)}`;
    if (ev.ends) schedule += ` ENDS ${sqlString(ev.ends)}`;
  }
  const status = ev.status === 'ENABLE' ? 'ENABLE' : 'DISABLE';
  const completion =
    ev.onCompletion === 'PRESERVE' ? 'ON COMPLETION PRESERVE' : 'ON COMPLETION NOT PRESERVE';
  const comment = ev.comment ? ` COMMENT ${sqlString(ev.comment, ev.sqlMode)}` : '';
  const body = ev.body.trim().endsWith(';') ? ev.body.trim().slice(0, -1) : ev.body.trim();
  const definer = ev.definer ? `DEFINER = ${formatMysqlDefiner(ev.definer)} ` : '';
  const event = `DELIMITER ;;
CREATE ${definer}EVENT \`${ev.name.replace(/`/g, '``')}\` ON SCHEDULE ${schedule} ${completion} ${status}${comment} DO ${body};;
DELIMITER ;
`;
  const create = underSqlMode(event, ev.sqlMode);
  if (!ev.timezone) return create;
  return (
    `SET @darang_dump_tz = @@time_zone;\nSET time_zone = ${sqlString(ev.timezone)};\n` +
    create +
    `SET time_zone = @darang_dump_tz;\n`
  );
}
