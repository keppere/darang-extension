import { defineWorkerExtension } from '@host/worker/define';
import { postgresqlCore } from '@ext/dialect-postgresql/shared';
import { PostgreSQLAdapter } from './PostgreSQLAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: postgresqlCore,
  createAdapter: () => new PostgreSQLAdapter()
});
