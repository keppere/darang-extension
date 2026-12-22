import { defineWorkerExtension } from '@host/worker/define';
import { mssqlCore } from '@ext/dialect-mssql/shared';
import { MSSQLAdapter } from './MSSQLAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: mssqlCore,
  createAdapter: () => new MSSQLAdapter()
});
