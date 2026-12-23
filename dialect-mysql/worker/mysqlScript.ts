import { splitStatements, tokenize } from '@host/shared/sql';

export type MysqlScriptPlan =
  | { kind: 'single' }
  | { kind: 'single-rewritten'; sql: string }
  | { kind: 'empty' }
  | { kind: 'multi'; statements: string[]; hasDelimiter: boolean };

const DELIMITER_LINE_RE = /^\s*delimiter\b/im;

/**
 * Cheap pre-check so single-statement queries without internal semicolons or `DELIMITER`
 * directives pay zero tokenization/splitting cost.
 */
export function mightHaveMultipleStatements(sql: string): boolean {
  if (DELIMITER_LINE_RE.test(sql)) return true;
  const firstSemi = sql.indexOf(';');
  if (firstSemi === -1) return false;
  for (let i = firstSemi + 1; i < sql.length; i++) {
    if (!/\s/.test(sql[i])) return true;
  }
  return false;
}

/**
 * True when a split fragment contains executable SQL (anything other than whitespace,
 * punctuation, or plain comments; MySQL conditional `/*! ...` comments are executable).
 */
export function isExecutableMysqlSql(sql: string): boolean {
  return tokenize(sql, 'mysql').some(
    t =>
      (t.type !== 'comment' && t.type !== 'whitespace' && t.type !== 'punctuation') ||
      (t.type === 'comment' && t.value.startsWith('/*!'))
  );
}

/**
 * Classifies a MySQL query string as a single statement (pass-through), an empty/comment-only
 * script, or a multi-statement script split using the dialect-aware statement splitter.
 */
export function splitMysqlScript(sql: string): MysqlScriptPlan {
  if (!mightHaveMultipleStatements(sql)) {
    return { kind: 'single' };
  }

  const hasDelimiter = DELIMITER_LINE_RE.test(sql);
  const statements = splitStatements(sql, 'mysql').filter(isExecutableMysqlSql);

  if (statements.length === 0) {
    return { kind: 'empty' };
  }

  if (statements.length === 1) {
    return hasDelimiter ? { kind: 'single-rewritten', sql: statements[0] } : { kind: 'single' };
  }

  return { kind: 'multi', statements, hasDelimiter };
}
