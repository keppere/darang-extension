// PostgreSQL as a backup dialect. The run, the chunk walk and the bisection are the shared
// engine's; this is the catalog knowledge and the SQL.

import type { BackupDialect } from '@host/main/backup';
import type { ObjectKind } from '@host/main/backup';
import { finalizePg } from './pgFinalize';
import { pgTableSql } from './pgHashSql';
import {
  createObject,
  dropStatement,
  listObjects,
  readDefinitions,
  readShape,
  tableStats
} from './pgObjects';
import {
  checkPgCompatibility,
  ensurePgTargetDatabase,
  findPgInaccessibleTables,
  isDefaultPgObject,
  preflightPg,
  pgVersionNote,
  readPgDatabase,
  readPgIdentity
} from './pgServerInfo';
import { TARGET_SESSION_PG } from './pgSession';
import { fitWarnings } from '@host/main/backup';
import { PG_FIT_RULES } from './pgFitRules';

/**
 * Reverse of how things are created. Triggers, policies and constraints go first; views before the tables they read;
 * functions after the tables whose defaults call them; types after the functions that take them; schemas last.
 */
const DROP_ORDER: readonly ObjectKind[] = [
  'comment',
  'policy',
  'trigger',
  'foreign_key',
  'constraint',
  'index',
  'view',
  'matview',
  'table',
  'function',
  'procedure',
  'sequence',
  'type',
  'extension',
  'schema'
];

export const postgresDialect: BackupDialect = {
  id: 'postgresql',
  label: 'PostgreSQL',
  systemDatabases: new Set([
    'template0',
    'template1',
    'rdsadmin',
    'cloudsqladmin',
    'azure_maintenance',
    'azure_sys'
  ]),
  session: TARGET_SESSION_PG,
  dropOrder: DROP_ORDER,
  beforeTables: [['schema'], ['extension'], ['type'], ['sequence'], ['function', 'procedure']],
  afterTables: [
    ['function', 'procedure'],
    ['view', 'matview'],
    ['index'],
    ['constraint'],
    ['foreign_key'],
    ['trigger'],
    ['policy'],
    ['comment']
  ],
  retryKinds: new Set<ObjectKind>(['type', 'function', 'procedure', 'view', 'matview']),
  // A function whose body names a table can only be created after it (SQL-standard bodies are checked at creation).
  lateKinds: new Set<ObjectKind>(['function', 'procedure']),
  suspendsTriggers: false,
  // Only ENABLE ALWAYS and ENABLE REPLICA triggers fire under session_replication_role = replica.
  suspendsTrigger: def => def.meta?.enabled === 'A' || def.meta?.enabled === 'R',
  rebuildCascades: true,
  tableSql: pgTableSql,

  isDefaultObject: isDefaultPgObject,

  readIdentity: readPgIdentity,
  checkCompatibility: checkPgCompatibility,
  versionNote: pgVersionNote,
  fitWarnings: (source, target, defs) => fitWarnings(PG_FIT_RULES, source, target, defs),
  preflight: preflightPg,
  // Never shown: the catalog lists every object whatever the account may read, so `createDropProver` always proves.
  unprovenDropWarning: (kind, count) =>
    `${count} ${kind}${count === 1 ? ' was' : 's were'} left on the destination: the source account cannot be shown to see ${count === 1 ? 'it' : 'them'}.`,

  readDatabase: readPgDatabase,
  ensureTargetDatabase: ensurePgTargetDatabase,

  listObjects: query => listObjects(query),
  readDefinitions: (query, _database, refs, _side, _q, onUnreadable) =>
    readDefinitions(query, refs, onUnreadable),
  findInaccessibleTables: (query, _database, tables) => findPgInaccessibleTables(query, tables),
  // The catalog lists every object whatever the account may read, so an object that is not listed is gone.
  createDropProver: () => async () => true,
  dropStatement: ref => dropStatement(ref),
  create: (query, def, _q, existing) => createObject(query, def, existing),

  tableStats: query => tableStats(query),
  readShape: (query, _database, table) => readShape(query, table),
  finalize: finalizePg
};
