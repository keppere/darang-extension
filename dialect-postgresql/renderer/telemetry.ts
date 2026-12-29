import type {
  DialectProvider,
  ConnectionStats,
  RunningQuery,
  QueryStat,
  LogEntry,
  DatabaseThroughput,
  NumericValue,
  TelemetryRemedy,
  AiContextQueries
} from '@host/renderer/telemetry';

type ConnectionStatsRow = { connected?: NumericValue; active?: NumericValue };
type IndexReadRow = { index_reads?: NumericValue; seq_reads?: NumericValue };
type ThroughputRow = {
  fetched?: NumericValue;
  inserted?: NumericValue;
  updated?: NumericValue;
  deleted?: NumericValue;
};
type RunningQueryRow = {
  pid: number | string;
  database?: string | null;
  application?: string | null;
  client_ip?: string | null;
  query?: string | null;
  state?: string | null;
  duration_ms?: NumericValue;
};
type QueryStatRow = {
  query?: string | null;
  rows?: NumericValue;
  calls?: NumericValue;
  min?: NumericValue;
  mean?: NumericValue;
  max?: NumericValue;
};
type LogRow = {
  time?: string | number | Date | null;
  host?: string | null;
  message?: string | null;
};

export class PostgreSQLProvider implements DialectProvider {
  readonly supportsTelemetry = true;
  readonly supportsQueryStats = true;
  readonly supportsLogs = true;
  readonly showsBlockedBy = false;
  readonly statsRemedy: TelemetryRemedy = {
    appliesTo: error => {
      const lower = error.toLowerCase();
      return lower.includes('pg_stat_statements') && lower.includes('exist');
    },
    label: 'Enable pg_stat_statements',
    statements: [
      {
        sql: 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;',
        failureMessage: 'Failed to execute CREATE EXTENSION query.'
      }
    ],
    fallbackError: 'Failed to enable pg_stat_statements extension.'
  };
  readonly logsRemedy = null;
  readonly logsPreflight = null;
  readonly hasTopQueriesPanel = true;
  readonly aiContextQueries: AiContextQueries = {
    runningQueries: `SELECT pid, datname as database, application_name as application, query, state, round(extract(epoch from (clock_timestamp() - query_start)) * 1000) as duration_ms FROM pg_stat_activity WHERE backend_type = 'client backend' AND query IS NOT NULL AND state != 'idle' LIMIT 30`,
    queryStats: `SELECT query, rows, calls, round(min_exec_time::numeric, 3)::double precision as min, round(mean_exec_time::numeric, 3)::double precision as mean, round(max_exec_time::numeric, 3)::double precision as max FROM pg_stat_statements ORDER BY calls DESC LIMIT 20`,
    runningDurationToMs: 1
  };

  getConnectionStatsQuery(): string {
    return `SELECT 
              count(*)::integer as connected, 
              count(*) FILTER (WHERE state = 'active')::integer as active 
            FROM pg_stat_activity
            WHERE backend_type = 'client backend';`;
  }
  parseConnectionStats(rows: ConnectionStatsRow[]): ConnectionStats {
    const row = rows?.[0];
    return {
      connected: Number(row?.connected || 0),
      active: Number(row?.active || 0)
    };
  }

  getIndexReadRatioQuery(): string {
    return `SELECT 
              COALESCE(sum(idx_tup_fetch), 0)::bigint as index_reads, 
              COALESCE(sum(seq_tup_read), 0)::bigint as seq_reads 
            FROM pg_stat_user_tables;`;
  }
  parseIndexReadRatio(rows: IndexReadRow[]): number {
    const row = rows?.[0];
    const idxReads = Number(row?.index_reads || 0);
    const seqReads = Number(row?.seq_reads || 0);
    const totalReads = idxReads + seqReads;
    return totalReads > 0 ? (idxReads / totalReads) * 100 : 100;
  }

  getThroughputQuery(_dbName: string): string {
    // pg_stat_database.tup_returned also counts rows read from the catalogs, most of them by the app's own panels.
    return `SELECT 
              ((SELECT COALESCE(sum(seq_tup_read), 0) FROM pg_stat_user_tables)
                + (SELECT COALESCE(sum(idx_tup_read), 0) FROM pg_stat_user_indexes))::bigint as fetched, 
              tup_inserted as inserted, 
              tup_updated as updated, 
              tup_deleted as deleted 
             FROM pg_stat_database 
             WHERE datname = current_database();`;
  }
  parseThroughput(rows: ThroughputRow[]): DatabaseThroughput {
    const row = rows?.[0];
    return {
      fetched: Number(row?.fetched || 0),
      inserted: Number(row?.inserted || 0),
      updated: Number(row?.updated || 0),
      deleted: Number(row?.deleted || 0)
    };
  }

  getRunningQueriesQuery(): string {
    return `SELECT 
              pid, 
              datname as database, 
              application_name as application, 
              COALESCE(client_addr::text, 'local') || ':' || COALESCE(client_port::text, '') as client_ip, 
              query, 
              state,
              round(extract(epoch from (clock_timestamp() - query_start)) * 1000) as duration_ms
            FROM pg_stat_activity
            WHERE backend_type = 'client backend' AND query IS NOT NULL;`;
  }
  parseRunningQueries(rows: RunningQueryRow[], onlyIdle: boolean): RunningQuery[] {
    const result = rows.map(r => ({
      pid: r.pid,
      database: r.database || '',
      application: r.application || '',
      clientIp: r.client_ip || '',
      query: r.query || '',
      state: r.state || '',
      durationMs: Number(r.duration_ms || 0)
    }));
    if (onlyIdle) {
      return result.filter(r => r.state === 'idle');
    } else {
      return result.filter(r => r.state !== 'idle');
    }
  }

  getTerminateQuery(pid: number | string): string {
    return `SELECT pg_terminate_backend(${pid});`;
  }

  getQueryStatsQuery(): string {
    return `SELECT 
              query, 
              rows, 
              calls, 
              round(min_exec_time::numeric, 3)::double precision as min, 
              round(mean_exec_time::numeric, 3)::double precision as mean, 
              round(max_exec_time::numeric, 3)::double precision as max 
            FROM pg_stat_statements 
            ORDER BY calls DESC 
            LIMIT 50;`;
  }
  parseQueryStats(rows: QueryStatRow[]): QueryStat[] {
    return rows.map(r => ({
      query: r.query || '',
      rows: Number(r.rows || 0),
      calls: Number(r.calls || 0),
      min: Number(r.min || 0),
      mean: Number(r.mean || 0),
      max: Number(r.max || 0)
    }));
  }
  getResetQueryStatsQuery(): string {
    return `SELECT pg_stat_statements_reset();`;
  }

  /** The server log is a file SQL cannot read everywhere, so this is the latest statement of each open session. */
  getLogsQuery(): string {
    return `SELECT query_start as time, COALESCE(host(client_addr), 'local') as host, query as message 
            FROM pg_stat_activity 
            WHERE backend_type = 'client backend' AND query IS NOT NULL AND query != ''
            ORDER BY query_start DESC 
            LIMIT 50;`;
  }
  parseLogs(rows: LogRow[]): LogEntry[] {
    return rows.map(r => ({
      time: r.time ? new Date(r.time).toLocaleString() : '',
      host: String(r.host || ''),
      message: String(r.message || '')
    }));
  }
}
