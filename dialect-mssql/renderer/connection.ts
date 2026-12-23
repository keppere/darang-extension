import type { DialectConnectionUi } from '@host/renderer/dialects';
import { createNetworkSections } from '@host/renderer/connectionDialog';
import { mssqlNetworkExtras } from './connectionFields';

export const mssqlConnectionUi: DialectConnectionUi = {
  meta: { label: 'SQL Server', blurb: 'T-SQL · 1433', primaryLabel: 'Save and connect' },
  sections: [...createNetworkSections(mssqlNetworkExtras)]
};
