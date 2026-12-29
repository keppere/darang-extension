import { tokenize } from '@host/shared/sqlTokenizer';

/** PRAGMAs with an argument that read something, or set a value of the file itself. */
const NOT_OF_THE_CONNECTION = new Set([
  'APPLICATION_ID',
  'FOREIGN_KEY_CHECK',
  'FOREIGN_KEY_LIST',
  'INCREMENTAL_VACUUM',
  'INDEX_INFO',
  'INDEX_LIST',
  'INDEX_XINFO',
  'INTEGRITY_CHECK',
  'OPTIMIZE',
  'QUICK_CHECK',
  'TABLE_INFO',
  'TABLE_LIST',
  'TABLE_XINFO',
  'USER_VERSION',
  'WAL_CHECKPOINT'
]);

const firstWords = (statement: string) =>
  tokenize(statement, 'sqlite')
    .filter(t => t.type !== 'whitespace' && t.type !== 'comment')
    .slice(0, 8)
    .map(t => t.value);

/** The database that a `PRAGMA journal_mode` names. */
export function journalSchema(statement: string): string | undefined {
  const words = firstWords(statement);
  return words[2] === '.' ? words[1].replace(/^["'`[]|["'`\]]$/g, '') : undefined;
}

/** Whether a statement reads or sets how long its handle waits for a lock. */
export function isAboutWait(statement: string): boolean {
  const words = firstWords(statement).map(word => word.toUpperCase());
  return words[0] === 'PRAGMA' && words[words[2] === '.' ? 3 : 1] === 'BUSY_TIMEOUT';
}

/**
 * What a statement leaves behind on the handle it runs on: a transaction, or something that lasts until the handle closes
 * (a setting, a temporary object). `journal`: a journal mode, which lasts like a setting unless the file is in WAL mode.
 */
export function stateLeftBy(statement: string): 'transaction' | 'lasting' | 'journal' | undefined {
  const words = firstWords(statement).map(word => word.toUpperCase());
  switch (words[0]) {
    case 'BEGIN':
    case 'SAVEPOINT':
      return 'transaction';
    case 'PRAGMA': {
      const name = words[2] === '.' ? 3 : 1;
      const isSet = words[name + 1] === '=' || words[name + 1] === '(';
      if (isSet && words[name] === 'JOURNAL_MODE') {
        return /^["'`[]?WAL["'`\]]?$/.test(words[name + 2]) ? undefined : 'journal';
      }
      return isSet && !NOT_OF_THE_CONNECTION.has(words[name]) ? 'lasting' : undefined;
    }
    case 'CREATE': {
      if (words[1] === 'TEMP' || words[1] === 'TEMPORARY') return 'lasting';
      const dot = words.indexOf('.');
      return dot > 0 && /^["'`[]?TEMP["'`\]]?$/.test(words[dot - 1]) ? 'lasting' : undefined;
    }
    default:
      return undefined;
  }
}
