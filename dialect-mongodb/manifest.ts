import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-mongodb',
  label: 'MongoDB',
  description:
    'Connect to MongoDB servers, replica sets and sharded clusters: browse and edit documents, query in mongosh syntax and build pipelines.',
  version: '1.0.0',
  kind: 'dialect',
  activation: [
    'onDialect:mongodb',
    'onTabKind:mongo-documents',
    'onTabKind:mongo-schema',
    'onTabKind:mongo-indexes',
    'onTabKind:mongo-pipeline',
    'onTabKind:mongo-changes',
    'onTabKind:mongo-topology',
    'onTabKind:mongo-insights',
    'onTabKind:mongo-logs'
  ],
  ipc: { prefixes: ['mongodb:'], portEvents: ['mongodb:changes-port'] },
  dialects: [
    {
      id: 'mongodb',
      label: 'MongoDB',
      blurb: 'Document store · 27017',
      pickerOrder: 90,
      settingsOrder: 90,
      navigatorOrder: 90,
      uriSchemes: ['mongodb', 'mongodb+srv']
    }
  ],
  settingsPages: [
    {
      id: 'mongodb',
      title: 'MongoDB',
      group: 'Databases and dialects',
      intro:
        'Defaults for new MongoDB connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['mongodb', 'mongo', 'atlas', 'document', 'bson'],
      dialect: 'mongodb',
      order: 90
    }
  ]
};
