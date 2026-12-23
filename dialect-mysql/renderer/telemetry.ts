import type {
  DialectProvider,
  ConnectionStats,
  RunningQuery,
  QueryStat,
  LogEntry,
  DatabaseThroughput,
  NumericValue,
  TelemetryRemedy,
  TelemetryLogsPreflight,
  AiContextQueries
} from '@host/renderer/telemetry';

// SHOW GLOBAL STATUS: the driver spells the columns Variable_name/Value, some servers lower-case them.
type StatusRow = {
  Variable_name?: string;
  variable_name?: string;
  Value?: NumericValue;
  value?: NumericValue;
};
// SHOW FULL PROCESSLIST. The driver returns one spelling of each column; the type lists both and
// marks the id required so the `Id || id` chain stays a number.
type ProcessRow = {
  Id: number;
  id: number;
  db?: string | null;
  User?: string | null;
  user?: string | null;
  Host?: string | null;
  host?: string | null;
  Info?: string | null;
  info?: string | null;
  Command?: string | null;
  command?: string | null;
  Time?: NumericValue;
  time?: NumericValue;
};
type QueryStatRow = {
  query?: string | null;
  rows?: NumericValue;
  calls?: NumericValue;
  min?: NumericValue;
  mean?: NumericValue;
  max?: NumericValue;
};
type GeneralLogRow = { time?: string | null; host?: string | null; message?: string | null };

export class MySQLProvider implements DialectProvider {
  readonly supportsTelemetry = true;
  readonly supportsQueryStats = true;
  readonly supportsLogs = true;
  readonly showsBlockedBy = false;
  readonly statsRemedy = null;
  readonly logsRemedy: TelemetryRemedy = {
    appliesTo: error => error.includes('general_log is disabled') || error.includes('log_output'),
    label: 'Enable MySQL General Log',
    statements: [
      {
        sql: "SET GLOBAL log_output = 'TABLE';",
        failureMessage: 'Failed to set log_output = TABLE.'
      },
      { sql: "SET GLOBAL general_log = 'ON';", failureMessage: 'Failed to set general_log = ON.' }
    ],
    fallbackError: 'Failed to enable MySQL general log.'
  };
  readonly logsPreflight: TelemetryLogsPreflight = {
    sql: 'SELECT @@global.general_log as enabled, @@global.log_output as output;',
    assertReadable: row => {
      const enabled = String(row.enabled).toUpperCase();
      const output = String(row.output).toUpperCase();
      if (enabled !== 'ON' && enabled !== '1') {
        throw new Error(
          'MySQL general log is disabled (general_log = OFF). Please enable it to query recent logs.'
        );
      }
      if (!output.includes('TABLE')) {
        throw new Error(
          'MySQL general log output is not set to TABLE (log_output = ' +
            output +
            '). Please set log_output to TABLE to query logs from the database.'
        );
      }
    }
  };
  readonly hasTopQueriesPanel = false;
  readonly aiContextQueries: AiContextQueries = {
    runningQueries: 'SHOW FULL PROCESSLIST',
    queryStats: `SELECT DIGEST_TEXT as query, SUM_ROWS_SENT as \`rows\`, COUNT_STAR as calls, round(MIN_TIMER_WAIT/1000000000, 3) as min, round(AVG_TIMER_WAIT/1000000000, 3) as mean, round(MAX_TIMER_WAIT/1000000000, 3) as max FROM performance_schema.events_statements_summary_by_digest ORDER BY calls DESC LIMIT 20`,
    runningDurationToMs: 1000
  };

  getConnectionStatsQuery(): string {
    return `SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected', 'Threads_running');`;
  }
  parseConnectionStats(rows: StatusRow[]): ConnectionStats {
    const connectedRow = rows.find(
      r => r.Variable_name === 'Threads_connected' || r.variable_name === 'Threads_connected'
    );
    const activeRow = rows.find(
      r => r.Variable_name === 'Threads_running' || r.variable_name === 'Threads_running'
    );
    return {
      connected: Number(connectedRow?.Value || connectedRow?.value || 0),
      active: Number(activeRow?.Value || activeRow?.value || 0)
    };
  }

  getIndexReadRatioQuery(): string {
    return `SHOW GLOBAL STATUS WHERE Variable_name IN ('Handler_read_key', 'Handler_read_next', 'Handler_read_rnd', 'Handler_read_rnd_next');`;
  }
  parseIndexReadRatio(rows: StatusRow[]): number {
    const getValue = (name: string) => {
      const r = rows.find(row => row.Variable_name === name || row.variable_name === name);
      return Number(r?.Value || r?.value || 0);
    };
    const idxReads = getValue('Handler_read_key') + getValue('Handler_read_next');
    const seqReads = getValue('Handler_read_rnd') + getValue('Handler_read_rnd_next');
    const totalReads = idxReads + seqReads;
    return totalReads > 0 ? (idxReads / totalReads) * 100 : 100;
  }

  getThroughputQuery(_dbName: string): string {
    return `SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_select', 'Com_insert', 'Com_update', 'Com_delete');`;
  }
  parseThroughput(rows: StatusRow[]): DatabaseThroughput {
    const getValue = (name: string) => {
      const r = rows.find(row => row.Variable_name === name || row.variable_name === name);
      return Number(r?.Value || r?.value || 0);
    };
    return {
      fetched: getValue('Com_select'),
      inserted: getValue('Com_insert'),
      updated: getValue('Com_update'),
      deleted: getValue('Com_delete')
    };
  }

  getRunningQueriesQuery(): string {
    return `SHOW FULL PROCESSLIST;`;
  }
  parseRunningQueries(rows: ProcessRow[], onlyIdle: boolean): RunningQuery[] {
    const result = rows.map(r => ({
      pid: r.Id || r.id,
      database: r.db || '',
      application: r.User || r.user || '',
      clientIp: r.Host || r.host || '',
      query: r.Info || r.info || '',
      state: r.Command || r.command || '',
      durationMs: Number(r.Time || r.time || 0) * 1000
    }));
    if (onlyIdle) {
      return result.filter(r => r.state === 'Sleep');
    } else {
      return result.filter(r => r.state !== 'Sleep' && r.query);
    }
  }

  getTerminateQuery(pid: number | string): string {
    return `KILL ${pid};`;
  }

  getQueryStatsQuery(): string {
    return `SELECT 
              DIGEST_TEXT as query, 
              SUM_ROWS_SENT as \`rows\`, 
              COUNT_STAR as calls, 
              round(MIN_TIMER_WAIT/1000000000, 3) as min, 
              round(AVG_TIMER_WAIT/1000000000, 3) as mean, 
              round(MAX_TIMER_WAIT/1000000000, 3) as max 
            FROM performance_schema.events_statements_summary_by_digest 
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
    return `TRUNCATE TABLE performance_schema.events_statements_summary_by_digest;`;
  }

  getLogsQuery(): string {
    return `SELECT event_time as time, 'mysqld.service' as host, argument as message 
            FROM mysql.general_log 
            ORDER BY event_time DESC 
            LIMIT 50;`;
  }
  parseLogs(rows: GeneralLogRow[]): LogEntry[] {
    return rows.map(r => ({
      time: String(r.time || ''),
      host: String(r.host || 'mysqld.service'),
      message: String(r.message || '')
    }));
  }
}
