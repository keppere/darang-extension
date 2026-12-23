import { defaultTerminology, type DialectTerminology } from '@host/shared/dialects/terminology';

export const ansiTerminology: DialectTerminology = {
  ...defaultTerminology,
  serverLabel: version => (version ? `SQL ${version}` : 'SQL')
};
