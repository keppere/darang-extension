import {
  defaultTerminology,
  productWithVersion,
  type DialectTerminology
} from '@host/shared/dialects/terminology';

export const d1Terminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: productWithVersion('D1')
};
