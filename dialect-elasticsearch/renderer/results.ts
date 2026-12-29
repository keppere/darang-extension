import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';

/** What the server keeps about a document. They are no fields of it, so no table has them. */
const METADATA_COLUMNS: ReadonlySet<string> = new Set([
  '_index',
  '_routing',
  '_score',
  '_seq_no',
  '_primary_term'
]);

declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'dsl-translation': true;
  }
}

export const elasticsearchResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'dsl-translation', actions: [] },
  insertScript: {
    ...GENERIC_INSERT_SCRIPT,
    omitsField: ({ name }) => METADATA_COLUMNS.has(name)
  }
};
