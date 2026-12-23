import { environmentField, sslModeField } from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const elasticsearchConnectionDefaults: ConnectionDefaultsCapabilities<'elasticsearch'> = {
  dialect: 'elasticsearch',
  fields: [
    sslModeField('HTTPS with an optional CA and client certificate.'),
    environmentField,
    {
      id: 'queryMode',
      label: 'Default query language',
      description: 'What a new query tab starts in. You can still switch per tab.',
      target: 'tab',
      path: 'queryMode',
      control: {
        kind: 'select',
        options: [
          { value: 'sql', label: 'SQL' },
          { value: 'dsl', label: 'Query DSL' },
          { value: 'esql', label: 'ES|QL' }
        ]
      },
      default: 'sql'
    }
  ]
};
