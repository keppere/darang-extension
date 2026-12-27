import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dialect-redis',
  label: 'Redis',
  description: 'Connect to Redis and Valkey servers: inspect databases, keys and run commands.',
  version: '1.0.0',
  kind: 'dialect',
  // The kinds with `persisted: true`: a restored tab must find its extension before any connection opens.
  activation: ['onDialect:redis', 'onTabKind:redis-keys', 'onTabKind:redis-key'],
  ipc: { prefixes: ['redis:'], portEvents: ['redis:pubsub-port', 'redis:stream-port'] },
  dialects: [
    {
      id: 'redis',
      label: 'Redis',
      blurb: 'In-memory store · 6379',
      pickerOrder: 80,
      settingsOrder: 80,
      navigatorOrder: 80,
      uriSchemes: ['redis', 'rediss', 'redis+sentinel']
    }
  ],
  settingsPages: [
    {
      id: 'redis',
      title: 'Redis',
      group: 'Databases and dialects',
      intro:
        'Defaults for new Redis and Valkey connections. A saved connection keeps its own values, and each connection can still override these in its own dialog.',
      terms: ['redis', 'valkey', 'resp', 'key-value', 'cache'],
      dialect: 'redis',
      order: 80
    }
  ]
};
