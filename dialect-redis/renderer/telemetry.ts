import type {
  AiContextQueries,
  ConnectionStats,
  DatabaseThroughput,
  DialectProvider,
  InsightsCardDef,
  InsightsLabels,
  LogEntry,
  QueryStat,
  RunningQuery
} from '@host/renderer/telemetry';
import {
  parseRedisAiCommandStats,
  parseRedisAiRunning,
  parseRedisConnectionStats,
  parseRedisIndexReadRatio,
  parseRedisKeyspace,
  parseRedisLatencyLatest,
  parseRedisMemoryStats,
  parseRedisRunningQueries,
  parseRedisSlowlog,
  parseRedisThroughput,
  validateRedisClientId,
  type RedisTelemetryRow
} from '@ext/dialect-redis/shared/redisTelemetry';

const SLOWLOG_LIMIT = 128;

const REDIS_INSIGHTS_LABELS: Partial<InsightsLabels> = {
  connectionsTitle: 'Clients',
  connected: 'Connected clients',
  active: 'Blocked clients',
  readRatioTitle: 'Keyspace hit ratio',
  readRatio: 'Lookups that hit a key',
  throughputTitle: 'Commands',
  fetch: 'Reads',
  insert: 'Inserts',
  update: 'Updates',
  delete: 'Deletes'
};

const REDIS_INSIGHTS_CARDS: readonly InsightsCardDef[] = [
  {
    id: 'memory',
    title: 'Memory',
    query: 'MEMORY STATS',
    parse: parseRedisMemoryStats
  },
  {
    id: 'keyspace',
    title: 'Keyspace',
    query: 'INFO keyspace',
    parse: parseRedisKeyspace
  }
];

const REDIS_AI_CONTEXT_QUERIES: AiContextQueries = {
  runningQueries: 'CLIENT LIST',
  queryStats: 'INFO commandstats',
  runningDurationToMs: 1000,
  parseRunning: parseRedisAiRunning,
  parseStats: parseRedisAiCommandStats
};

export class RedisTelemetryProvider implements DialectProvider {
  readonly supportsTelemetry = true;
  readonly supportsQueryStats = true;
  readonly supportsLogs = true;
  readonly showsBlockedBy = false;
  readonly statsRemedy = null;
  readonly logsRemedy = null;
  readonly logsPreflight = null;
  readonly hasTopQueriesPanel = false;
  // Never SLOWLOG here: its arguments carry key names and values.
  readonly aiContextQueries: AiContextQueries = REDIS_AI_CONTEXT_QUERIES;
  readonly insightsLabels: Partial<InsightsLabels> = REDIS_INSIGHTS_LABELS;
  readonly insightsCards: readonly InsightsCardDef[] = REDIS_INSIGHTS_CARDS;

  getConnectionStatsQuery(): string {
    return 'INFO clients';
  }
  parseConnectionStats(rows: RedisTelemetryRow[]): ConnectionStats {
    // Redis executes commands on a single thread; a client "active" for longer than an instant is
    // one blocked on a command (`blocked_clients`).
    return parseRedisConnectionStats(rows);
  }

  getIndexReadRatioQuery(): string {
    return 'INFO stats';
  }
  parseIndexReadRatio(rows: RedisTelemetryRow[]): number {
    return parseRedisIndexReadRatio(rows);
  }

  getThroughputQuery(_dbName: string): string {
    return 'INFO commandstats';
  }
  parseThroughput(rows: RedisTelemetryRow[]): DatabaseThroughput {
    return parseRedisThroughput(rows);
  }

  getRunningQueriesQuery(): string {
    return 'CLIENT LIST';
  }
  parseRunningQueries(rows: RedisTelemetryRow[], onlyIdle: boolean): RunningQuery[] {
    return parseRedisRunningQueries(rows, onlyIdle);
  }

  getTerminateQuery(pid: number | string): string {
    return `CLIENT KILL ID ${validateRedisClientId(pid)}`;
  }

  getQueryStatsQuery(): string {
    return `SLOWLOG GET ${SLOWLOG_LIMIT}`;
  }
  parseQueryStats(rows: RedisTelemetryRow[]): QueryStat[] {
    return parseRedisSlowlog(rows);
  }
  getResetQueryStatsQuery(): string {
    return 'SLOWLOG RESET';
  }

  getLogsQuery(): string {
    return 'LATENCY LATEST';
  }
  parseLogs(rows: RedisTelemetryRow[]): LogEntry[] {
    return parseRedisLatencyLatest(rows);
  }
}
