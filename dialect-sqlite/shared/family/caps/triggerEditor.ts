import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';

// SQLite/D1 adapters wrap a from-scratch body in a
// `CREATE TRIGGER "name" timing event [OF cols] ON "table" FOR EACH ROW [WHEN (...)]\n<body>`
// shell — no DEFINER, FOLLOWS/PRECEDES ordering, or database-qualified-name concept.
// Level is always implicitly row-level.
function buildPreviewSql(args: TriggerPreviewArgs): string {
  const { triggerName, timing, event, table, body, condition, updateOfColumns } = args;
  const eventSql =
    event === 'UPDATE' && updateOfColumns && updateOfColumns.length > 0
      ? `UPDATE OF ${updateOfColumns.map(c => quoteDoubleQuoted(c)).join(', ')}`
      : event;
  const whenLine = condition && condition.trim() ? `  WHEN (${condition.trim()})\n` : '';
  return (
    `CREATE TRIGGER ${quoteDoubleQuoted(triggerName || 'trigger_name')}\n` +
    `  ${timing} ${eventSql}\n` +
    `  ON ${quoteDoubleQuoted(table || 'table_name')}\n` +
    `  FOR EACH ROW\n${whenLine}${body};`
  );
}

export const sqliteFamilyTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Enter the trigger body. Use BEGIN ... END for multiple statements.',
  defaultBodyTemplate: 'BEGIN\n  -- trigger body\nEND',
  extraTimingOptions: ['INSTEAD OF'],
  supportsWhenCondition: true,
  buildPreviewSql
};
