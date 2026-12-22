import type { TableDefinition } from '@shared/types/query.types';
import { buildDuckdbPreviewSql } from './duckdbTableDdl';

// The preview is DuckDBAdapter's own plan (src/utils/sql/duckdbTableDdl.ts): the statements shown here are the ones
// createTable / editTable run, including the rebuild DuckDB needs for most edits.
export function buildDuckdbPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  schema?: string
): string {
  return buildDuckdbPreviewSql(def, mode, initialDefinition, { schema });
}
