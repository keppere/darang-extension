import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const mongoTerminology: DialectTerminology = {
  ...defaultTerminology,
  table: 'Collection',
  tablePlural: 'Collections',
  row: 'Document',
  rowPlural: 'Documents',
  column: 'Field',
  columnPlural: 'Fields',
  schema: 'Schema',
  primaryKey: '_id',
  queryLanguage: 'MongoDB',
  emptyTablesMessage: { empty: 'No collections', noMatch: 'No matching collections' },
  dropTableLabel: 'Drop Collection',
  createTableLabel: 'New Collection',
  editTableLabel: 'Edit Collection',
  addRowLabel: 'Add Document',
  duplicateRowLabel: 'Duplicate Document',
  deleteRowLabel: 'Delete Document',
  restoreRowLabel: 'Restore Document',
  viewRowDetailsLabel: 'View Document',
  readOnlyColumnLabel: 'Read-only field',
  deleteTableConsequence: 'Every document in it is deleted along with the collection.',
  destructiveExamples: 'dropping a collection or running updateMany() without a filter',
  tableReadOnlyInsertWarning: 'Query results are read-only in the grid.',
  previewActionLabel: 'Preview Commands',
  previewItemPlural: 'Commands',
  copyStatementLabel: 'Copy Command',
  rowCountUnit: 'docs',
  serverLabel: productWithVersion('MongoDB')
};
