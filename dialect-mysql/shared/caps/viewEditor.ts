import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { ViewPreviewArgs } from '@host/shared/dialects/viewEditor';
import { formatMysqlDefiner } from '../mysqlDump';

function buildPreviewSql(args: ViewPreviewArgs): string {
  const { viewName, body, database, algorithm, securityType, checkOption, definer } = args;
  const { mode, originalName } = args;
  const algo = algorithm && algorithm !== 'UNDEFINED' ? `ALGORITHM = ${algorithm} ` : '';
  const definerPart = definer ? `DEFINER = ${formatMysqlDefiner(definer)} ` : '';
  const sec = securityType ? `SQL SECURITY ${securityType} ` : '';
  const check = checkOption && checkOption !== 'NONE' ? ` WITH ${checkOption} CHECK OPTION` : '';
  const isRename = mode === 'edit' && !!originalName && originalName !== viewName;
  const verb = mode === 'edit' && !isRename ? 'CREATE OR REPLACE' : 'CREATE';
  const dropOld = isRename ? `\nDROP VIEW \`${database}\`.\`${originalName}\`;` : '';
  return `${verb} ${algo}${definerPart}${sec}VIEW \`${database}\`.\`${viewName || 'view_name'}\` AS\n${body}${check};${dropOld}`;
}

export const mysqlViewEditorCapabilities: CapsInput<'viewEditor'> = {
  supportsAlgorithm: true,
  supportsSecurity: true,
  supportsCheckOption: true,
  buildPreviewSql
};
