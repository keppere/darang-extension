import { defineWorkerExtension } from '@host/worker/define';
import { mysqlCore } from '@ext/dialect-mysql/shared';
import { MySQLAdapter } from './MySQLAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: mysqlCore,
  createAdapter: () => new MySQLAdapter()
});
