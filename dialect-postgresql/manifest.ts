import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-postgresql',
  label: 'PostgreSQL',
  description:
    'Connect to PostgreSQL servers: browse schemas, run queries, edit data and back up a database to another server.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:postgresql'],
  dialects: [
    {
      id: 'postgresql',
      label: 'PostgreSQL',
      blurb: 'Server · 5432',
      pickerOrder: 10,
      settingsOrder: 10,
      navigatorOrder: 10,
      uriSchemes: ['postgres', 'postgresql']
    }
  ],
  settingsPages: [
    {
      id: 'postgresql',
      title: 'PostgreSQL',
      group: 'Databases and dialects',
      intro:
        'Defaults for new PostgreSQL connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['postgres', 'pg'],
      dialect: 'postgresql',
      order: 10
    }
  ]
};
