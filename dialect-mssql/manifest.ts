import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-mssql',
  label: 'SQL Server',
  description: 'Connect to Microsoft SQL Server: browse schemas, run queries and edit data.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:mssql'],
  dialects: [
    {
      id: 'mssql',
      label: 'SQL Server',
      blurb: 'T-SQL · 1433',
      pickerOrder: 60,
      settingsOrder: 40,
      navigatorOrder: 30,
      uriSchemes: ['sqlserver', 'mssql'],
      connectionStringKeys: ['server', 'data source', 'address', 'addr', 'network address']
    }
  ],
  settingsPages: [
    {
      id: 'mssql',
      title: 'SQL Server',
      group: 'Databases and dialects',
      intro:
        'Defaults for new SQL Server connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['mssql', 'azure sql', 't-sql'],
      dialect: 'mssql',
      order: 40
    }
  ]
};
