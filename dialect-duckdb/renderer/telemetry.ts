import { UnsupportedTelemetryProvider } from '@host/renderer/telemetry';

// An embedded engine, like SQLite: there is no server process to ask for connections, a query log or statistics.
export class DuckDBProvider extends UnsupportedTelemetryProvider {
  constructor() {
    super('DuckDB');
  }
}
