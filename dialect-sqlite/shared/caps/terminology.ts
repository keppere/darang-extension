import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const sqliteTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: productWithVersion('SQLITE')
};
