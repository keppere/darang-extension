import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-elasticsearch',
  label: 'Elasticsearch',
  description: 'Connect to Elasticsearch clusters: browse indices and run queries.',
  version: '1.1.0',
  kind: 'dialect',
  activation: ['onDialect:elasticsearch'],
  dialects: [
    {
      id: 'elasticsearch',
      label: 'Elasticsearch',
      blurb: 'HTTP cluster · 9200',
      pickerOrder: 50,
      settingsOrder: 60,
      navigatorOrder: 60,
      uriSchemes: ['http', 'https']
    }
  ],
  settingsPages: [
    {
      id: 'elasticsearch',
      title: 'Elasticsearch',
      group: 'Databases and dialects',
      intro:
        'Defaults for new Elasticsearch connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['elastic', 'dsl', 'esql', 'es|ql'],
      dialect: 'elasticsearch',
      order: 60
    }
  ]
};
