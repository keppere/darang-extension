import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';

// SQLite has no CREATE OR REPLACE VIEW, no ALGORITHM / SQL SECURITY / CHECK OPTION, and no
// db-qualified names in this editor's context — a view edit is DROP + CREATE.
function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, mode, originalName } = args;
  const create = `CREATE VIEW ${quoteDoubleQuoted(viewName || 'view_name')} AS\n${body};`;
  if (mode !== 'edit') return create;
  // Drop the view that currently exists (its prior name on a rename), then recreate.
  const dropName = quoteDoubleQuoted(
    (originalName && originalName !== viewName ? originalName : viewName) || 'view_name'
  );
  return `DROP VIEW IF EXISTS ${dropName};\n${create}`;
}

export const sqliteFamilyViewEditorCapabilities: CapsInput<'viewEditor'> = {
  editModeNote:
    'SQLite has no in-place view change: Save drops the view and creates it again in one transaction, with its column list and triggers.',
  buildPreviewSql
};
