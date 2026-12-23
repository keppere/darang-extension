import type { DialectConnectionUi } from '@host/renderer/dialects';
import { NETWORK_DATABASE_SECTIONS } from '@host/renderer/connectionDialog';

export const mysqlConnectionUi: DialectConnectionUi = {
  meta: { label: 'MySQL / MariaDB', blurb: 'Server · 3306', primaryLabel: 'Save and connect' },
  sections: [...NETWORK_DATABASE_SECTIONS]
};
