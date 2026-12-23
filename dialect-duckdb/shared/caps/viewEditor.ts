import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';

// DuckDB has CREATE OR REPLACE VIEW, so an edit is one in-place statement. It has no ALGORITHM, SQL SECURITY
// or CHECK OPTION. A name is `schema.view` within the catalog the connection points at.
function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, schema, mode, originalName } = args;
  const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
  const qualify = (n: string) => (schema ? `${q(schema)}.${q(n)}` : q(n));
  const name = qualify(viewName || 'view_name');
  const create = `CREATE ${mode === 'edit' ? 'OR REPLACE ' : ''}VIEW ${name} AS\n${body};`;
  if (mode === 'edit' && originalName && originalName !== viewName) {
    // A rename can't be a replace: drop the old name, then create the new one.
    return `DROP VIEW IF EXISTS ${qualify(originalName)};\nCREATE VIEW ${name} AS\n${body};`;
  }
  return create;
}

export const duckdbViewEditorCapabilities: CapsInput<'viewEditor'> = {
  buildPreviewSql
};
