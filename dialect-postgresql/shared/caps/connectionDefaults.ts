import {
  connectTimeoutField,
  environmentField,
  sslModeField
} from '@host/shared/dialects/connectionDefaultFields';
import type { ConnectionDefaultsCapabilities } from '@host/shared/dialects/connectionDefaults';

export const postgresqlConnectionDefaults: ConnectionDefaultsCapabilities<'postgresql'> = {
  dialect: 'postgresql',
  fields: [
    connectTimeoutField,
    sslModeField(
      'Mirrors libpq sslmode. The verify modes need a CA certificate path on the connection.'
    ),
    environmentField,
    {
      id: 'statementTimeoutSec',
      label: 'Statement timeout',
      description:
        'Seconds before a statement you run is cancelled. 0 means no limit. The explorer’s own queries are never limited.',
      target: 'draft',
      path: 'pgOptions.statementTimeoutSec',
      control: { kind: 'number', min: 0, max: 86_400, unit: 's' },
      default: 0
    },
    {
      id: 'applicationName',
      label: 'Application name',
      description: 'Shown in pg_stat_activity. Empty keeps the server default.',
      target: 'draft',
      path: 'pgOptions.applicationName',
      control: { kind: 'text', maxLength: 63 },
      default: ''
    },
    {
      id: 'searchPath',
      label: 'search_path',
      description: 'For example "$user", public. Empty keeps the server default.',
      target: 'draft',
      path: 'pgOptions.searchPath',
      control: { kind: 'text', maxLength: 255 },
      default: ''
    }
  ]
};
