export interface DialectTerminology {
  /** Container of tables/indices: "Database" (SQL) | "Cluster" (ES) */
  database: string;
  databasePlural: string;
  /** Primary entity: "Table" (SQL) | "Index" (ES) */
  table: string;
  tablePlural: string;
  /** Record entity: "Row" (SQL) | "Document" (ES) */
  row: string;
  rowPlural: string;
  /** Property entity: "Column" (SQL) | "Field" (ES) */
  column: string;
  columnPlural: string;
  /** Structural definition: "Schema" / "DDL" (SQL) | "Mapping" (ES) */
  schema: string;
  /** Unique record identifier: "Primary Key" (SQL) | "Document ID (_id)" (ES) */
  primaryKey: string;
  /** Virtual table: "View" (SQL) | "Alias" (ES) */
  view: string;
  viewPlural: string;
  /** Query language: "SQL" | "DSL" */
  queryLanguage: string;

  /** Empty states for table/index folders */
  emptyTablesMessage: { empty: string; noMatch: string };

  /** Action labels for context menus and toolbars */
  dropTableLabel: string;
  createTableLabel: string;
  editTableLabel: string;
  addRowLabel: string;
  duplicateRowLabel: string;
  deleteRowLabel: string;
  restoreRowLabel: string;
  viewRowDetailsLabel: string;
  readOnlyColumnLabel: string;

  /** Consequence warning when dropping/deleting table/index */
  deleteTableConsequence: string;
  /** What a production connection asks to confirm by name, as in "Production: … here asks you to type …". */
  destructiveExamples: string;
  /** Warning when insert is disabled due to missing PK / _id */
  tableReadOnlyInsertWarning: string;

  /** Separator between generated statements in a preview: one blank line between multi-line
   *  requests (ES), one line break between single-line SQL statements. */
  generatedStatementSeparator: '\n' | '\n\n';
  /** Tooltip of the button that previews the statements a save will run. */
  previewActionLabel: string;
  /** What a preview counts: "Preview 3 Queries" | "Preview 3 Requests". */
  previewItemPlural: string;
  /** Terminal-log action that copies a logged statement. */
  copyStatementLabel: string;
  /** Terminal-log action that opens a logged statement in an editor tab. */
  openInEditorLabel: string;
  /** What a terminal log's affected-count is a count of: "rows" | "docs". */
  rowCountUnit: string;
  /** Label of the button that returns from the JSON view to the grid: "Table" | "Grid". */
  gridAltViewLabel: string;
  /** The product and version as the status bar shows them. `version` is trimmed and may be empty. */
  serverLabel: (version: string) => string;
}

/** `<product> <version>`, or the bare product while the server version is unknown. */
export function productWithVersion(product: string): (version: string) => string {
  return version => (version ? `${product} ${version}` : product);
}

export const defaultTerminology: DialectTerminology = {
  database: 'Database',
  databasePlural: 'Databases',
  table: 'Table',
  tablePlural: 'Tables',
  row: 'Row',
  rowPlural: 'Rows',
  column: 'Column',
  columnPlural: 'Columns',
  schema: 'Schema',
  primaryKey: 'Primary Key',
  view: 'View',
  viewPlural: 'Views',
  queryLanguage: 'SQL',
  emptyTablesMessage: { empty: 'No tables', noMatch: 'No matching tables' },
  dropTableLabel: 'Drop Table',
  createTableLabel: 'New Table',
  editTableLabel: 'Edit Table',
  addRowLabel: 'Add New Row',
  duplicateRowLabel: 'Duplicate Row',
  deleteRowLabel: 'Delete Row',
  restoreRowLabel: 'Restore Row',
  viewRowDetailsLabel: 'View Row Details',
  readOnlyColumnLabel: 'Read-only column',
  deleteTableConsequence: 'Every row in it is deleted along with the table.',
  destructiveExamples: 'dropping a table or running an unqualified UPDATE',
  tableReadOnlyInsertWarning: 'Table is read-only — primary key not in result set',
  generatedStatementSeparator: '\n',
  previewActionLabel: 'Preview SQL Queries',
  previewItemPlural: 'Queries',
  copyStatementLabel: 'Copy SQL',
  openInEditorLabel: 'Open in query editor',
  rowCountUnit: 'rows',
  gridAltViewLabel: 'Table',
  serverLabel: version => version
};
