import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';
import { quoteBackticked } from '@host/shared/dialects/sqlSyntax';

function buildPreviewSql(args: TriggerPreviewArgs): string {
  const { triggerName, timing, event, table, body, database, definer, orderType, orderAnchor } =
    args;
  const definerPart = definer ? `DEFINER = ${definer} ` : '';
  const orderPart =
    orderType && orderType !== 'DEFAULT' && orderAnchor
      ? ` ${orderType} ${quoteBackticked(orderAnchor)}`
      : '';
  return (
    `CREATE ${definerPart}TRIGGER ${quoteBackticked(database)}.${quoteBackticked(triggerName || 'trigger_name')}\n` +
    `  ${timing} ${event}\n` +
    `  ON ${quoteBackticked(database)}.${quoteBackticked(table || 'table_name')}\n` +
    `  FOR EACH ROW${orderPart}\n${body};`
  );
}

export const mysqlTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Enter the trigger body. Use BEGIN ... END for multiple statements.',
  defaultBodyTemplate: 'BEGIN\n  -- trigger body\nEND',
  supportsOrdering: true,
  supportsDefiner: true,
  metadataFields: ['definer', 'created', 'actionOrder', 'sqlMode'],
  buildPreviewSql
};
