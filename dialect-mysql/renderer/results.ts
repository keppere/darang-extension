import { GENERIC_INSERT_SCRIPT, type DialectResultsUi } from '@host/renderer/dialects';
import { isMysqlSpatialType, mysqlGeometrySql } from '../shared/mysqlValues';

export const mysqlResultsUi: DialectResultsUi = {
  planUi: { viewKind: 'json-tree', actions: [] },
  insertScript: {
    ...GENERIC_INSERT_SCRIPT,
    literal: (val, type) =>
      typeof val === 'string' && isMysqlSpatialType(type) ? mysqlGeometrySql(val) : null
  }
};
