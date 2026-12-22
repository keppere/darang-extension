import { defaultTerminology, type DialectTerminology } from '@host/shared/dialects/terminology';

export const redisTerminology: DialectTerminology = {
  ...defaultTerminology,
  table: 'Key',
  tablePlural: 'Keys',
  row: 'Entry',
  rowPlural: 'Entries',
  column: 'Field',
  columnPlural: 'Fields',
  schema: 'Keyspace',
  primaryKey: 'Key',
  queryLanguage: 'Redis',
  emptyTablesMessage: { empty: 'No keys', noMatch: 'No matching keys' },
  dropTableLabel: 'Delete Key',
  createTableLabel: 'New Key',
  editTableLabel: 'Edit Key',
  deleteTableConsequence: 'This key and its value will be deleted.',
  tableReadOnlyInsertWarning: 'Command results are read-only in the grid.',
  previewActionLabel: 'Preview Commands',
  previewItemPlural: 'Commands',
  copyStatementLabel: 'Copy Command',
  openInEditorLabel: 'Open in command console',
  rowCountUnit: 'entries',
  // getVersion() already formats `server_name` first (e.g. "Valkey 8.1.13" or "Redis 8.12.2").
  serverLabel: version => version || 'Redis'
};
