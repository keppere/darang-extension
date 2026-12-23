import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-sqlite',
  label: 'SQLite',
  description:
    'Open SQLite database files: browse their tables, run queries and edit data. Built into Darang.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:sqlite'],
  nativeDependencies: ['better-sqlite3'],
  dialects: [
    {
      id: 'sqlite',
      label: 'SQLite',
      blurb: 'Local file',
      pickerOrder: 30,
      settingsOrder: 30,
      navigatorOrder: 40,
      uriSchemes: ['sqlite', 'sqlite3'],
      fileExtensions: ['.sqlite', '.sqlite3', '.db']
    }
  ],
  settingsPages: [
    {
      id: 'sqlite',
      title: 'SQLite',
      group: 'Databases and dialects',
      intro:
        "Defaults for new SQLite connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. Options left alone keep SQLite's own default.",
      terms: [],
      dialect: 'sqlite',
      order: 30
    }
  ]
};
