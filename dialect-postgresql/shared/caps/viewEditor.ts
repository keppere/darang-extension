import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';

function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, schema, mode, originalName, checkOption } = args;
  const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
  const schemaName = schema || 'public';
  const name = q(viewName || 'view_name');
  const qualified = `${q(schemaName)}.${name}`;
  const checkClause =
    checkOption && checkOption !== 'NONE' ? `\nWITH ${checkOption} CHECK OPTION` : '';
  const rename =
    mode === 'edit' && originalName && originalName !== viewName
      ? `ALTER VIEW ${q(schemaName)}.${q(originalName)} RENAME TO ${name};\n`
      : '';
  return `${rename}CREATE OR REPLACE VIEW ${qualified} AS\n${body}${checkClause};`;
}

export const postgresViewEditorCapabilities: CapsInput<'viewEditor'> = {
  supportsCheckOption: true,
  buildPreviewSql
};
