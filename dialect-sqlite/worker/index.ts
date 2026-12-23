import { defineWorkerExtension } from '@host/worker/define';
import { sqliteCore } from '@ext/dialect-sqlite/shared';
import { SQLiteAdapter } from './SQLiteAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: sqliteCore,
  createAdapter: () => new SQLiteAdapter()
});
