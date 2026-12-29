import { splitStatements, tokenize } from '@host/shared/sql';

const LEAVES_STATE_BY_KEYWORD =
  /^(?:set(?!\s+(?:global|persist|persist_only|password|default\s+role|@@(?:global|persist|persist_only)\s*\.)\b[^,]*$)|create\s+(?:or\s+replace\s+)?temporary|prepare|lock|flush\s+tables?\b[\s\S]*\b(?:lock|export)|handler\b[\s\S]*\bopen|call\b[\s\S]*@)/i;
const LEAVES_STATE_ANYWHERE = /\bget_lock\s*\(|@(?:[\w.$]+|`[^`]*`|'')\s*:=|\binto\s+@/i;
const MAY_OPEN_TRANSACTION =
  /^(?:(?:begin|start|call|execute|xa)\b|(?:commit|rollback)\b[\s\S]*\bchain\b)/i;

/** The statements of `sql` without their comments and strings. An executable comment (`/*!40101 SET … *\/`) is code. */
function bareStatements(sql: string): string[] {
  return splitStatements(sql, 'mysql').map(statement =>
    tokenize(statement, 'mysql')
      .map(({ type, value }) => {
        if (type === 'literal') return "''";
        if (type !== 'comment') return value;
        return ` ${/^\/\*M?!\d*([\s\S]*)\*\/$/.exec(value)?.[1] ?? ''} `;
      })
      .join('')
      .trim()
  );
}

/**
 * Whether `sql` leaves something on the session it ran on that later statements depend on: a setting, a variable, a
 * temporary table, a prepared statement, a lock. What a routine does inside is not seen.
 */
export function leavesSessionState(sql: string): boolean {
  return bareStatements(sql).some(
    text => LEAVES_STATE_BY_KEYWORD.test(text) || LEAVES_STATE_ANYWHERE.test(text)
  );
}

/** Whether a transaction may be open after `sql`, so that the server has to be asked. */
export function mayOpenTransaction(sql: string): boolean {
  return bareStatements(sql).some(text => MAY_OPEN_TRANSACTION.test(text));
}

/** Whether `sql` moves its session to another database. */
export function changesDatabase(sql: string): boolean {
  return bareStatements(sql).some(text => /^use\b/i.test(text));
}
