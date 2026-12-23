// ──────────────────────────────────────────────
// DuckDBAdapter — implements DatabaseAdapter on @duckdb/node-api. Runs only inside worker.ts.
//
// Composed from DuckDBAdapter.core.ts (connection lifecycle, cancel, transactions, dialect helpers) plus one file
// per responsibility, assembled here with interface merging + Object.assign, the way SQLiteAdapter is. Each mixin
// types `this` as this composed class, so cross-file calls like `this.metaRows(...)` just work.
// ──────────────────────────────────────────────

import type { DatabaseAdapter } from '@host/worker/dialect';
import { DuckDBAdapterCore } from './DuckDBAdapter.core';
import { duckdbAdapterQueryMixin, type DuckDBAdapterQueryMixin } from './DuckDBAdapter.query';
import { duckdbAdapterSchemaMixin, type DuckDBAdapterSchemaMixin } from './DuckDBAdapter.schema';
import { duckdbAdapterDdlMixin, type DuckDBAdapterDdlMixin } from './DuckDBAdapter.ddl';
import { duckdbAdapterDmlMixin, type DuckDBAdapterDmlMixin } from './DuckDBAdapter.dml';
import { duckdbAdapterTableMixin, type DuckDBAdapterTableMixin } from './DuckDBAdapter.table';
import { duckdbAdapterExportMixin, type DuckDBAdapterExportMixin } from './DuckDBAdapter.export';
import { duckdbAdapterImportMixin, type DuckDBAdapterImportMixin } from './DuckDBAdapter.import';
import {
  duckdbAdapterUnsupportedMixin,
  type DuckDBAdapterUnsupportedMixin
} from './DuckDBAdapter.unsupported';

// Deliberate mixin composition: the interface declares the shape Object.assign below actually adds to the
// prototype at module load, before any instance is constructed.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface DuckDBAdapter
  extends
    DuckDBAdapterQueryMixin,
    DuckDBAdapterSchemaMixin,
    DuckDBAdapterDdlMixin,
    DuckDBAdapterDmlMixin,
    DuckDBAdapterTableMixin,
    DuckDBAdapterExportMixin,
    DuckDBAdapterImportMixin,
    DuckDBAdapterUnsupportedMixin {}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DuckDBAdapter extends DuckDBAdapterCore implements DatabaseAdapter {}

Object.assign(
  DuckDBAdapter.prototype,
  duckdbAdapterQueryMixin,
  duckdbAdapterSchemaMixin,
  duckdbAdapterDdlMixin,
  duckdbAdapterDmlMixin,
  duckdbAdapterTableMixin,
  duckdbAdapterExportMixin,
  duckdbAdapterImportMixin,
  duckdbAdapterUnsupportedMixin
);
