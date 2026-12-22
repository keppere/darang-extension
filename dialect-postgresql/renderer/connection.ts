import { manifest } from '@ext/dialect-postgresql/manifest';
import type { DialectConnectionUi } from '@host/renderer/dialects';
import { NETWORK_DATABASE_SECTIONS } from '@host/renderer/connectionDialog';

export const postgresqlConnectionUi: DialectConnectionUi = {
  meta: { label: manifest.label, blurb: 'Server · 5432', primaryLabel: 'Save and connect' },
  sections: [...NETWORK_DATABASE_SECTIONS]
};
