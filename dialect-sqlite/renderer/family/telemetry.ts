import { UnsupportedTelemetryProvider } from '@host/renderer/telemetry';

// SQLite (and Cloudflare D1, which runs SQLite under the hood) is an embedded, single-process
// database — there is no server process to report connection counts, throughput counters, or
// concurrently running queries, and no query-stats or general-log mechanism to read over SQL.
export class SQLiteProvider extends UnsupportedTelemetryProvider {
  constructor() {
    super('SQLite');
  }
}

export const sqliteTelemetryProvider = new SQLiteProvider();
