import type { IntrospectionLogCapabilities } from '@host/shared/dialects/introspectionLog';

/** What the terminal log shows for a schema read, in Redis's words: a database has keys, so no table read is sent. */
export const redisIntrospectionLog: IntrospectionLogCapabilities = {
  listDatabasesLogText: 'CONFIG GET databases',
  introspectionLogSql: (_kind, { database }) => `# ${database} holds keys, not tables`
};
