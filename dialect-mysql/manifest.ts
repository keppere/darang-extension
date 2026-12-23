import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-mysql',
  label: 'MySQL',
  description:
    'Connect to MySQL servers: browse schemas, run queries, edit data and back up a database to another server.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:mysql'],
  dialects: [
    {
      id: 'mysql',
      label: 'MySQL / MariaDB',
      blurb: 'Server · 3306',
      pickerOrder: 20,
      settingsOrder: 20,
      navigatorOrder: 20,
      uriSchemes: ['mysql', 'mariadb']
    }
  ],
  settingsPages: [
    {
      id: 'mysql',
      title: 'MySQL',
      group: 'Databases and dialects',
      intro:
        'Defaults for new MySQL connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['mariadb'],
      dialect: 'mysql',
      order: 20
    }
  ]
};
