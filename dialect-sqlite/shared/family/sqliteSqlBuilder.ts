import type { TableDefinition } from '@shared/types/query.types';
import { errorMessage } from '@shared/utils/errors';
import {
  createSqliteTableStatements,
  planSqliteTableEdit,
  type SqliteEditPlan,
  type SqliteLiveSchema
} from './sqliteTableDdl';

export function buildSQLitePreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  live?: SqliteLiveSchema,
  /** The engine has no `BEGIN`, and saves a request with several statements whole. */
  { isOneRequest = false } = {}
): string {
  if (mode === 'create') {
    const stmts = createSqliteTableStatements(def);
    return `${stmts.join(';\n\n')};`;
  }

  if (!initialDefinition) {
    return `-- No initial table structure loaded to compute SQL diff.`;
  }

  const resolvedLive: SqliteLiveSchema = live ?? {
    createTableSql: initialDefinition.tableOptions,
    indexes: (initialDefinition.indexes ?? [])
      .filter(i => !i.isPrimary && i.createOptions)
      .map(i => ({ name: i.name, sql: i.createOptions! }))
  };

  let plan: SqliteEditPlan;
  try {
    plan = planSqliteTableEdit(def, initialDefinition, resolvedLive);
  } catch (err) {
    return `-- ${errorMessage(err)}`;
  }
  if (plan.kind === 'noop') {
    return `-- No changes detected. Table is up to date.`;
  }

  if (plan.kind === 'alter') {
    const stmts = isOneRequest
      ? plan.statements
      : ['BEGIN TRANSACTION', ...plan.statements, 'COMMIT'];
    return `${stmts.join(';\n')};`;
  }

  const statements = isOneRequest ? plan.refillStatements : plan.previewStatements;
  const lines = statements.map(s => `${s};`);
  if (plan.triggerStatements.length === 0) {
    const commitIdx = lines.lastIndexOf('COMMIT;');
    const note =
      '-- Replay any triggers defined on this table (captured verbatim before DROP TABLE).';
    lines.splice(commitIdx === -1 ? lines.length : commitIdx, 0, note);
  }
  return lines.join('\n\n');
}
