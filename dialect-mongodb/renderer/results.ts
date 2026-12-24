import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { resultCellJson } from '@ext/dialect-mongodb/shared/resultJson';

// Its own view kind keeps MongoDB out of the dialects a saved plan file is matched against.
declare module '@host/renderer/dialects' {
  interface ExtensionPlanViewKinds {
    'mongo-none': true;
  }
}

export const mongoResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'mongo-none', actions: [] },
  insertScript: GENERIC_INSERT_SCRIPT,
  cellJson: (value, field, indent) => resultCellJson(value, field.type, indent)
};
