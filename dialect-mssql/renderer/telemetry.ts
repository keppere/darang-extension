import type {
  DialectProvider,
  ConnectionStats,
  RunningQuery,
  QueryStat,
  LogEntry,
  DatabaseThroughput,
  NumericValue
} from '@host/renderer/telemetry';

type ConnectionStatsRow = { connected?: NumericValue; active?: NumericValue };
type BufferCacheRow = { ratio?: NumericValue; base?: NumericValue };
type ThroughputRow = {
  fetched?: NumericValue;
  inserted?: NumericValue;
  updated?: NumericValue;
  deleted?: NumericValue;
};
type RunningQueryRow = {
  session_id: number | string;
  database_name?: string | null;
  application?: string | null;
  client_ip?: string | null;
  query?: string | null;
  state?: string | null;
  duration_ms?: NumericValue;
  blocking_session_id?: NumericValue;
};
type QueryStatRow = {
  query?: string | null;
  rows?: NumericValue;
  calls?: NumericValue;
  min?: NumericValue;
  mean?: NumericValue;
  max?: NumericValue;
};
type ErrorLogRow = {
  LogDate?: string | number | Date | null;
  ProcessInfo?: string | null;
  Text?: string | null;
};

// Most sys.dm_exec_* / sys.dm_os_* DMVs used below are exposed under the same name and shape on
// Azure SQL Database, already scoped to the current database by the platform itself — no
// server/database-scoped branching is needed in the query text. `xp_readerrorlog` is the one
// exception (it does not exist on Azure SQL DB at all), so getLogsQuery() branches internally on
// SERVERPROPERTY('EngineEdition') = 5 rather than failing outright.
export class MssqlProvider implements DialectProvider {
  readonly supportsTelemetry = true;
  readonly supportsQueryStats = true;
  // Honest for the common on-prem/Managed Instance case; getLogsQuery() itself degrades to an
  // explanatory row on Azure SQL DB rather than erroring, since supportsLogs is a static field
  // with no per-connection edition to branch on at construction time.
  readonly supportsLogs = true;
  readonly showsBlockedBy = true;
  readonly statsRemedy = null;
  readonly logsRemedy = null;
  readonly logsPreflight = null;
  readonly hasTopQueriesPanel = false;
  readonly aiContextQueries = null;

  getConnectionStatsQuery(): string {
    return `SELECT
              COUNT(*) AS connected,
              SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS active
            FROM sys.dm_exec_sessions
            WHERE is_user_process = 1;`;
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
              MAX(CASE WHEN counter_name = 'Buffer cache hit ratio' THEN cntr_value END) AS ratio,
              MAX(CASE WHEN counter_name = 'Buffer cache hit ratio base' THEN cntr_value END) AS base
            FROM sys.dm_os_performance_counters
            WHERE object_name LIKE '%Buffer Manager%'
              AND counter_name IN ('Buffer cache hit ratio', 'Buffer cache hit ratio base');`;
  }
  parseIndexReadRatio(rows: BufferCacheRow[]): number {
    const row = rows?.[0];
    const ratio = Number(row?.ratio || 0);
    const base = Number(row?.base || 0);
    return base > 0 ? (ratio / base) * 100 : 100;
  }

  getThroughputQuery(_dbName: string): string {
    // sys.dm_db_index_operational_stats is a database-scoped DMF: it always reports on whatever
    // database the connection executing this query is in, so dbName isn't referenced in the SQL.
    return `SELECT
              SUM(range_scan_count + singleton_lookup_count) AS fetched,
              SUM(leaf_insert_count) AS inserted,
              SUM(leaf_update_count) AS updated,
              SUM(leaf_delete_count) AS deleted
            FROM sys.dm_db_index_operational_stats(DB_ID(), NULL, NULL, NULL);`;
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
              s.session_id AS session_id,
              DB_NAME(s.database_id) AS database_name,
              s.program_name AS application,
              COALESCE(c.client_net_address, '') AS client_ip,
              COALESCE(rt.text, ct.text, '') AS query,
              CASE WHEN r.session_id IS NULL THEN 'sleeping' ELSE s.status END AS state,
              COALESCE(r.total_elapsed_time, DATEDIFF(MILLISECOND, s.last_request_end_time, GETDATE())) AS duration_ms,
              r.blocking_session_id AS blocking_session_id
            FROM sys.dm_exec_sessions s
            LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
            LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
            OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) rt
            OUTER APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) ct
            WHERE s.is_user_process = 1
              AND s.session_id <> @@SPID;`;
  }
  parseRunningQueries(rows: RunningQueryRow[], onlyIdle: boolean): RunningQuery[] {
    const result = rows.map(r => {
      const blockedBy = Number(r.blocking_session_id || 0);
      return {
        pid: r.session_id,
        database: r.database_name || '',
        application: r.application || '',
        clientIp: r.client_ip || '',
        query: r.query || '',
        state: String(r.state || ''),
        durationMs: Number(r.duration_ms || 0),
        blockedBy: blockedBy > 0 ? blockedBy : undefined
      };
    });
    if (onlyIdle) {
      return result.filter(r => r.state === 'sleeping');
    } else {
      return result.filter(r => r.state !== 'sleeping');
    }
  }

  getTerminateQuery(pid: number | string): string {
    // KILL takes a session id as a literal in the statement text — it can't be a bound parameter
    // — so this is the one place a value is interpolated. Validate it's a safe positive integer
    // first and interpolate the coerced number, never the raw input, to close the injection
    // surface entirely.
    const sessionId = Number(pid);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      throw new Error(`Refusing to terminate: '${pid}' is not a valid SQL Server session id.`);
    }
    return `KILL ${sessionId};`;
  }

  getQueryStatsQuery(): string {
    // The plan cache (dm_exec_query_stats) is always on and holds what ran a moment ago; Query Store only
    // captures what its capture mode keeps (AUTO skips cheap ad-hoc statements, even on SQL Server 2022 where
    // it is on by default) but remembers across restarts. So read the cache and add the Query Store texts the
    // cache no longer has, instead of choosing one and showing nothing for the other's statements.
    return `WITH cache AS (
              SELECT
                t.text AS query,
                SUM(qs.total_rows) AS [rows],
                SUM(qs.execution_count) AS calls,
                MIN(qs.min_elapsed_time) / 1000.0 AS min,
                SUM(qs.total_elapsed_time) / 1000.0 / NULLIF(SUM(qs.execution_count), 0) AS mean,
                MAX(qs.max_elapsed_time) / 1000.0 AS max
              FROM sys.dm_exec_query_stats qs
              CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) t
              GROUP BY t.text
            ),
            store AS (
              SELECT
                qt.query_sql_text AS query,
                SUM(rs.count_executions * rs.avg_rowcount) AS [rows],
                SUM(rs.count_executions) AS calls,
                MIN(rs.min_duration) / 1000.0 AS min,
                AVG(rs.avg_duration) / 1000.0 AS mean,
                MAX(rs.max_duration) / 1000.0 AS max
              FROM sys.query_store_runtime_stats rs
              JOIN sys.query_store_plan p ON p.plan_id = rs.plan_id
              JOIN sys.query_store_query q ON q.query_id = p.query_id
              JOIN sys.query_store_query_text qt ON qt.query_text_id = q.query_text_id
              GROUP BY qt.query_sql_text
            )
            SELECT TOP 50 query, [rows], calls, min, mean, max
            FROM (
              SELECT query, [rows], calls, min, mean, max FROM cache
              UNION ALL
              SELECT query, [rows], calls, min, mean, max FROM store
              WHERE query NOT IN (SELECT query FROM cache WHERE query IS NOT NULL)
            ) merged
            ORDER BY calls DESC;`;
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
    // Unlike Postgres's pg_stat_statements_reset() or MySQL's TRUNCATE of the digest table, SQL
    // Server has no safe, targeted reset here: DBCC FREEPROCCACHE flushes the *entire server's*
    // plan cache (every database, every connection), and Query Store has no equivalent "clear my
    // stats only" command. There's no safe query to hand back, so this throws rather than offer
    // a destructive one — matching UnsupportedTelemetryProvider's convention for a dialect that
    // doesn't offer a given action.
    throw new Error(
      'Resetting query stats is not offered for SQL Server: DBCC FREEPROCCACHE would clear the ' +
        "entire server's plan cache, not just this database's, so there is no safe equivalent to " +
        'expose here.'
    );
  }

  getLogsQuery(): string {
    return `IF CAST(SERVERPROPERTY('EngineEdition') AS INT) = 5
            BEGIN
              SELECT
                CAST(GETDATE() AS datetime) AS LogDate,
                N'Darang' AS ProcessInfo,
                N'The SQL Server error log is not available on Azure SQL Database; use Azure Monitor / diagnostic settings instead.' AS [Text];
            END
            ELSE
            BEGIN
              EXEC sys.xp_readerrorlog 0, 1;
            END`;
  }
  parseLogs(rows: ErrorLogRow[]): LogEntry[] {
    return rows.map(r => ({
      time: r.LogDate ? new Date(r.LogDate).toLocaleString() : new Date().toLocaleString(),
      host: String(r.ProcessInfo || 'SQL Server'),
      message: String(r.Text || '')
    }));
  }
}
