import { quoteDoubleQuoted } from '../sqlSyntax';
import type { TriggerEditorCapabilities, TriggerPreviewArgs } from '../triggerEditor';

function buildPreviewSql(args: TriggerPreviewArgs): string {
  const { triggerName, timing, event, table, body } = args;
  return (
    `CREATE TRIGGER ${quoteDoubleQuoted(triggerName || 'trigger_name')}\n` +
    `  ${timing} ${event}\n` +
    `  ON ${quoteDoubleQuoted(table || 'table_name')}\n` +
    `  FOR EACH ROW\n${body};`
  );
}

export const defaultTriggerEditorCapabilities: TriggerEditorCapabilities = {
  bodyModel: 'inline-procedural',
  bodyTabLabel: 'Trigger Body',
  bodyHelpText: 'Trigger editing is not available for generic SQL.',
  defaultBodyTemplate: '',
  supportsOrdering: false,
  supportsBeforeTiming: true,
  extraTimingOptions: [],
  extraEventOptions: [],
  supportsLevel: false,
  supportsWhenCondition: false,
  supportsDefiner: false,
  metadataFields: [],
  buildPreviewSql
};
