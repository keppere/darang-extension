import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-d1',
  label: 'Cloudflare D1',
  description:
    'Connect to Cloudflare D1 databases: browse their tables, run queries and edit data.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:d1'],
  dialects: [
    {
      id: 'd1',
      label: 'Cloudflare D1',
      blurb: 'API token',
      pickerOrder: 40,
      settingsOrder: 50,
      navigatorOrder: 50
    }
  ],
  settingsPages: [
    {
      id: 'd1',
      title: 'Cloudflare D1',
      group: 'Databases and dialects',
      intro:
        'Defaults for new Cloudflare D1 connections. A saved connection keeps its own values, and each connection can still override these in its own dialog. The account id, database id and API token are saved per connection, sealed under your master key.',
      terms: ['cloudflare'],
      dialect: 'd1',
      order: 50
    }
  ]
};
