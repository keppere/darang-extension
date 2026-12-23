import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';

function buildPreviewSql(args: TriggerPreviewArgs): string {
  const { triggerName, timing, event, table, body, schema, level, condition, updateOfColumns } =
    args;
  const schemaName = schema || 'public';
  const trgLevel = level === 'STATEMENT' ? 'FOR EACH STATEMENT' : 'FOR EACH ROW';
  const whenClause = condition && condition.trim() ? `WHEN (${condition.trim()}) ` : '';
  const eventSql =
    event === 'UPDATE' && updateOfColumns && updateOfColumns.length > 0
      ? `UPDATE OF ${updateOfColumns.map(c => quoteDoubleQuoted(c)).join(', ')}`
      : event;
  return (
    `CREATE TRIGGER ${quoteDoubleQuoted(triggerName || 'trigger_name')}\n` +
    `  ${timing} ${eventSql}\n` +
    `  ON ${quoteDoubleQuoted(schemaName)}.${quoteDoubleQuoted(table || 'table_name')}\n` +
    `  ${trgLevel}\n` +
    `  ${whenClause}${body};`
  );
}

export const postgresTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyModel: 'function-call',
  bodyTabLabel: 'Trigger Function Call',
  bodyHelpText:
    'PostgreSQL triggers must execute a trigger function. Or edit the raw EXECUTE FUNCTION statement below.',
  defaultBodyTemplate: 'EXECUTE FUNCTION function_name()',
  extraTimingOptions: ['INSTEAD OF'],
  extraEventOptions: ['TRUNCATE'],
  supportsLevel: true,
  supportsWhenCondition: true,
  buildPreviewSql
};
