// MariaDB's sequences: qualified by their database, read as a table of one row, renamed with `RENAME TABLE`.

import type {
  QualifiedSequenceFields,
  SequenceFields,
  SequenceStatements
} from '@host/renderer/dialects';
import { quoteBackticked } from '@host/shared/dialects/sqlSyntax';

const qualified = (database: string, name: string) =>
  `${quoteBackticked(database)}.${quoteBackticked(name)}`;

function cacheClause(cacheSize: string): string {
  const n = cacheSize.trim();
  return n === '' || n === '0' ? 'NOCACHE' : `CACHE ${n}`;
}

export function mysqlSequenceDetailsSql(database: string, name: string): string {
  return (
    `SELECT 'bigint' AS data_type, ` +
    `CAST(start_value AS CHAR) AS start_value, ` +
    `CAST(minimum_value AS CHAR) AS min_value, ` +
    `CAST(maximum_value AS CHAR) AS max_value, ` +
    `CAST(increment AS CHAR) AS increment_by, ` +
    `cycle_option AS cycle, ` +
    `CAST(cache_size AS CHAR) AS cache_size, ` +
    `CAST(next_not_cached_value AS CHAR) AS last_value ` +
    `FROM ${qualified(database, name)};`
  );
}

export function buildMysqlSequenceCreate(
  database: string,
  name: string,
  f: SequenceFields
): string {
  const parts: string[] = [];
  // A sequence that counts down starts at its largest value.
  const isDescending = f.incrementBy.trim().startsWith('-');
  const start = isDescending ? f.maxVal : f.minVal || '1';
  if (start) parts.push(`START WITH ${start}`);
  parts.push(f.minVal ? `MINVALUE ${f.minVal}` : 'NO MINVALUE');
  parts.push(f.maxVal ? `MAXVALUE ${f.maxVal}` : 'NO MAXVALUE');
  parts.push(`INCREMENT BY ${f.incrementBy || '1'}`);
  parts.push(cacheClause(f.cacheSize));
  parts.push(f.cycle ? 'CYCLE' : 'NOCYCLE');
  return `CREATE SEQUENCE ${qualified(database, name || 'sequence_name')} ${parts.join(' ')};`;
}

export function buildMysqlSequenceAlter(
  old: QualifiedSequenceFields,
  next: QualifiedSequenceFields
): string[] {
  const sqls: string[] = [];
  const database = old.schema;

  const parts: string[] = [];
  if (next.minVal !== old.minVal) {
    parts.push(next.minVal ? `MINVALUE ${next.minVal}` : 'NO MINVALUE');
  }
  if (next.maxVal !== old.maxVal) {
    parts.push(next.maxVal ? `MAXVALUE ${next.maxVal}` : 'NO MAXVALUE');
  }
  if (next.incrementBy !== old.incrementBy) {
    parts.push(`INCREMENT BY ${next.incrementBy || '1'}`);
  }
  if (next.cacheSize !== old.cacheSize) {
    parts.push(cacheClause(next.cacheSize));
  }
  if (next.cycle !== old.cycle) {
    parts.push(next.cycle ? 'CYCLE' : 'NOCYCLE');
  }
  if (parts.length > 0) {
    sqls.push(`ALTER SEQUENCE ${qualified(database, old.name)} ${parts.join(' ')};`);
  }
  // Last, so that a refused change leaves the sequence with the name the editor knows.
  if (next.name !== old.name) {
    sqls.push(
      `RENAME TABLE ${qualified(database, old.name)} TO ${qualified(database, next.name)};`
    );
  }
  return sqls;
}

export const mysqlSequenceAdvanceSql = (database: string, name: string) =>
  `SELECT NEXTVAL(${qualified(database, name)}) AS val;`;

export const mysqlSequenceRestartSql = (database: string, name: string) =>
  `ALTER SEQUENCE ${qualified(database, name)} RESTART;`;

export const mysqlSequenceSetNextSql = (database: string, name: string, value: number | string) => {
  const text = typeof value === 'number' ? String(Math.trunc(value)) : value.trim();
  if (!/^[+-]?\d+$/.test(text)) throw new Error('Please enter a valid whole number');
  return `ALTER SEQUENCE ${qualified(database, name)} RESTART WITH ${text};`;
};

export const mysqlSequenceDropSql = (database: string, name: string) =>
  `DROP SEQUENCE IF EXISTS ${qualified(database, name)};`;

export const mysqlSequenceStatements: SequenceStatements = {
  detailsSql: '',
  detailsFor: mysqlSequenceDetailsSql,
  drop: mysqlSequenceDropSql,
  create: buildMysqlSequenceCreate,
  alter: buildMysqlSequenceAlter,
  advance: mysqlSequenceAdvanceSql,
  restart: mysqlSequenceRestartSql,
  setNext: mysqlSequenceSetNextSql
};
