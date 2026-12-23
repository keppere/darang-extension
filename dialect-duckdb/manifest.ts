import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-duckdb',
  label: 'DuckDB',
  description:
    'Open DuckDB database files: browse their tables, run queries and edit data on your machine.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:duckdb'],
  nativeDependencies: ['@duckdb/node-api'],
  dialects: [
    {
      id: 'duckdb',
      label: 'DuckDB',
      blurb: 'Local file',
      pickerOrder: 70,
      settingsOrder: 70,
      navigatorOrder: 70,
      uriSchemes: ['duckdb'],
      fileExtensions: ['.duckdb', '.ddb']
    }
  ],
  settingsPages: [
    {
      id: 'duckdb',
      title: 'DuckDB',
      group: 'Databases and dialects',
      intro:
        "Defaults for new DuckDB connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. Options left alone keep DuckDB's own default.",
      terms: ['duck', 'parquet', 'analytics'],
      dialect: 'duckdb',
      order: 70
    }
  ]
};
