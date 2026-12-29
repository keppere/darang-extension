import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';
import { formatMysqlDefiner } from '../mysqlDump';

function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, database, algorithm, securityType, checkOption, definer } = args;
  const algo = algorithm && algorithm !== 'UNDEFINED' ? `ALGORITHM = ${algorithm} ` : '';
  const definerPart = definer ? `DEFINER = ${formatMysqlDefiner(definer)} ` : '';
  const sec = securityType ? `SQL SECURITY ${securityType} ` : '';
  const check = checkOption && checkOption !== 'NONE' ? ` WITH ${checkOption} CHECK OPTION` : '';
  return `CREATE OR REPLACE ${algo}${definerPart}${sec}VIEW \`${database}\`.\`${viewName || 'view_name'}\` AS\n${body}${check};`;
}

export const mysqlViewEditorCapabilities: CapsInput<'viewEditor'> = {
  supportsAlgorithm: true,
  supportsSecurity: true,
  supportsCheckOption: true,
  buildPreviewSql
};
