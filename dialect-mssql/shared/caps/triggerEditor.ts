import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import type { TriggerPreviewArgs } from '@host/shared/dialects/triggerEditor';
import { quoteBracketed } from '@host/shared/dialects/sqlSyntax';

// SQL Server triggers are inline T-SQL (`AS BEGIN ... END`, INSTEAD OF supported, no TRUNCATE event,
// ordering via `sp_settriggerorder` rather than FOLLOWS/PRECEDES), and one trigger may fire on several
// events (`AFTER INSERT, UPDATE, DELETE`): the editor keeps the whole set, because saving only the first
// one would silently stop the trigger firing on the others.
function buildPreviewSql(args: TriggerPreviewArgs): string {
  const { triggerName, timing, event, events, table, body, schema } = args;
  const fires = events && events.length > 0 ? events.join(', ') : event;
  const owner = schema ? `${quoteBracketed(schema)}.` : '';
  return (
    `CREATE TRIGGER ${owner}${quoteBracketed(triggerName || 'trigger_name')}\n` +
    `  ON ${owner}${quoteBracketed(table || 'table_name')}\n` +
    `  ${timing === 'INSTEAD OF' ? 'INSTEAD OF' : 'AFTER'} ${fires}\nAS\n${body.trim().replace(/;+$/, '')};`
  );
}

export const mssqlTriggerEditorCapabilities: CapsInput<'triggerEditor'> = {
  bodyHelpText: 'Enter the trigger body T-SQL.',
  defaultBodyTemplate: 'SET NOCOUNT ON;\n-- use inserted / deleted',
  supportsBeforeTiming: false,
  extraTimingOptions: ['INSTEAD OF'],
  multipleEvents: true,
  buildPreviewSql
};
