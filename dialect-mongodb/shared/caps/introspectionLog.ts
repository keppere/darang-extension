import type { IntrospectionLogCapabilities } from '@host/shared/dialects/introspectionLog';

const databaseText = (database: string) => `db.getSiblingDB(${JSON.stringify(database)})`;

/** What the terminal log shows for a schema read, in the shell's words. */
export const mongoIntrospectionLog: IntrospectionLogCapabilities = {
  listDatabasesLogText: 'db.adminCommand({ listDatabases: 1 });',
  dropDatabaseLogText: database => `${databaseText(database)}.dropDatabase();`,
  introspectionLogSql(kind, { database, table }) {
    const db = databaseText(database);
    if (kind === 'tables') return `${db}.getCollectionInfos();`;
    const collection = `${db}.getCollection(${JSON.stringify(table ?? '')})`;
    return kind === 'indexes' ? `${collection}.getIndexes();` : `${collection}.findOne();`;
  }
};
