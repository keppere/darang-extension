import { defineWorkerExtension } from '@host/worker/define';
import { duckdbCore } from '@ext/dialect-duckdb/shared';
import { DuckDBAdapter } from './DuckDBAdapter';

/** The DB worker registers `core` before it creates an adapter (its SQL rules run here too). */
export const { core, createAdapter } = defineWorkerExtension({
  kind: 'dialect',
  core: duckdbCore,
  createAdapter: () => new DuckDBAdapter()
});
