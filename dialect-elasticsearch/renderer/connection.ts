import type { DialectConnectionUi } from '@host/renderer/dialects';
import { NETWORK_DATABASE_SECTIONS } from '@host/renderer/connectionDialog';

export const elasticsearchConnectionUi: DialectConnectionUi = {
  meta: { label: 'Elasticsearch', blurb: 'HTTP cluster · 9200', primaryLabel: 'Save and connect' },
  // A cluster has no tunnel, databases or advanced options: the connection and its TLS only.
  sections: NETWORK_DATABASE_SECTIONS.filter(s => s.id === 'connection' || s.id === 'security')
};
