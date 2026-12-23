import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const duckdbTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: productWithVersion('DUCKDB')
};
