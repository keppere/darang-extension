import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';

// SQL Server uses CREATE OR ALTER VIEW and has no ALGORITHM / SQL SECURITY. WITH SCHEMABINDING and
// WITH CHECK OPTION are both kept by the editor: a save that dropped SCHEMABINDING would unbind the view
// (or fail on an indexed one).
function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, schema, checkOption, schemaBinding } = args;
  const q = (n: string) => `[${n.replace(/]/g, ']]')}]`;
  const prefix = schema ? `${q(schema)}.` : '';
  const binding = schemaBinding ? ' WITH SCHEMABINDING' : '';
  const cleanBody = body.trim().replace(/;+$/, '');
  const check = checkOption && checkOption !== 'NONE' ? '\nWITH CHECK OPTION' : '';
  return `CREATE OR ALTER VIEW ${prefix}${q(viewName || 'view_name')}${binding} AS\n${cleanBody}${check};`;
}

export const mssqlViewEditorCapabilities: CapsInput<'viewEditor'> = {
  supportsCheckOption: true,
  supportsSchemaBinding: true,
  buildPreviewSql
};
