import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const mssqlTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: productWithVersion('SQL Server (TDS)')
};
