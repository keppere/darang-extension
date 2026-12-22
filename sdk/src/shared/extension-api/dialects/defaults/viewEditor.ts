import { quoteDoubleQuoted } from '../sqlSyntax';
import type { ViewEditorCapabilities, ViewPreviewArgs } from '../viewEditor';

function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body } = args;
  return `CREATE VIEW ${quoteDoubleQuoted(viewName || 'view_name')} AS\n${body};`;
}

export const defaultViewEditorCapabilities: ViewEditorCapabilities = {
  supportsAlgorithm: false,
  supportsSecurity: false,
  supportsCheckOption: false,
  buildPreviewSql
};
