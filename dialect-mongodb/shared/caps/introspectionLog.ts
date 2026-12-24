import type { IntrospectionLogCapabilities } from '@host/shared/dialects/introspectionLog';

/** What the terminal log shows for a schema read, in the shell's words. */
export const mongoIntrospectionLog: IntrospectionLogCapabilities = {
  introspectionLogSql(kind, { database, table }) {
    const db = `db.getSiblingDB(${JSON.stringify(database)})`;
    if (kind === 'tables') return `${db}.getCollectionInfos();`;
    const collection = `${db}.getCollection(${JSON.stringify(table ?? '')})`;
    return kind === 'indexes' ? `${collection}.getIndexes();` : `${collection}.findOne();`;
  }
};
