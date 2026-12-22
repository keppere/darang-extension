import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const postgresqlTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: productWithVersion('PostgreSQL')
};
