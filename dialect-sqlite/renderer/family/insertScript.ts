import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { sqliteLiteral } from '@ext/dialect-sqlite/shared/family/sqliteValues';

export const sqliteInsertScript: DialectResultsUi['insertScript'] = {
  ...GENERIC_INSERT_SCRIPT,
  literal: (value, type, text) =>
    sqliteLiteral(value) ?? GENERIC_INSERT_SCRIPT.literal(value, type, text)
};
