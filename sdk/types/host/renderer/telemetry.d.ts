/** One row of a telemetry query as the driver returns it. Each provider narrows it to the columns
 *  its own query selects. */
type TelemetryRow = Record<string, unknown>;
/** A numeric column as drivers deliver it: a number, a bigint/decimal string, or null. */
type NumericValue = number | string | null | undefined;
interface RunningQuery {
    pid: number | string;
    database: string;
    application: string;
    clientIp: string;
    query: string;
    state: string;
    durationMs: number;
    /** SQL Server: the session id blocking this one, from sys.dm_exec_requests.blocking_session_id
     *  (0 = not blocked, surfaced here as undefined). Other dialects leave this unset. */
    blockedBy?: number | string;
}
interface QueryStat {
    query: string;
    rows: number;
    calls: number;
    min: number;
    mean: number;
    max: number;
}
interface LogEntry {
    time: string;
    host: string;
    message: string;
}
interface ConnectionStats {
    connected: number;
    active: number;
}
interface DatabaseThroughput {
    fetched: number;
    inserted: number;
    updated: number;
    deleted: number;
}
/** A one-click fix for a telemetry panel that failed because a server feature is off. */
interface TelemetryRemedy {
    /** Whether the panel's error message is the one this fix answers. */
    appliesTo(error: string): boolean;
    /** The button's text. */
    label: string;
    /** Run in order, on the monitored connection; the first one that fails stops the fix. */
    statements: readonly {
        sql: string;
        failureMessage: string;
    }[];
    /** Shown when running the fix throws without a message of its own. */
    fallbackError: string;
}
/** A check run before reading the logs, so a disabled log source explains itself instead of returning nothing. */
interface TelemetryLogsPreflight {
    sql: string;
    /** Throws an Error whose message tells the user what to enable, given the first row of `sql`. */
    assertReadable(row: TelemetryRow): void;
}
/** Every string the Insights tab draws for its three built-in cards. */
interface InsightsLabels {
    connectionsTitle: string;
    connected: string;
    active: string;
    readRatioTitle: string;
    readRatio: string;
    throughputTitle: string;
    fetch: string;
    insert: string;
    update: string;
    delete: string;
}
/** What a provider-supplied Insights card renders after parsing its query rows. */
type InsightsCardContent = {
    kind: 'stats';
    items: readonly {
        label: string;
        value: string;
    }[];
} | {
    kind: 'table';
    columns: readonly string[];
    rows: readonly (readonly string[])[];
    emptyMessage?: string;
};
/** One card a provider adds to Insights: one query per poll, its rows parsed into what the card shows. */
interface InsightsCardDef {
    id: string;
    title: string;
    query: string;
    parse(rows: TelemetryRow[]): InsightsCardContent;
}
interface AiRunningQuery {
    pid: string | number;
    query: string;
    state: string;
    durationMs: number;
}
interface AiQueryStat {
    query: string;
    calls: number;
    meanMs: number;
    maxMs: number;
    rows: number;
}
/** The catalog SQL the assistant's sidebar context runs to describe the Insights and Logs & Queries tabs. */
interface AiContextQueries {
    runningQueries: string;
    queryStats: string;
    /** Multiplier from the running-queries duration column to milliseconds (some dialects report seconds). */
    runningDurationToMs: number;
    parseRunning?(rows: TelemetryRow[]): AiRunningQuery[];
    parseStats?(rows: TelemetryRow[]): AiQueryStat[];
}
interface DialectProvider {
    /** Whether this dialect exposes any server-side connection/throughput/running-query
     *  telemetry over plain SQL at all. False for the embedded, single-process file
     *  dialects (no server process to introspect) and for the unimplemented SQL Server placeholder —
     *  their query-returning methods below throw rather than run a broken query against the
     *  connection. */
    supportsTelemetry: boolean;
    /** Whether this dialect has a query-stats mechanism (e.g. performance_schema,
     *  Postgres's pg_stat_statements). */
    supportsQueryStats: boolean;
    /** Whether getLogsQuery()/parseLogs() return something meaningful for this dialect. */
    supportsLogs: boolean;
    /** Whether the running-queries table has a "Blocked By" column (SQL Server's blocking_session_id). */
    readonly showsBlockedBy: boolean;
    /** Offered when the query-statistics panel fails because its source is not enabled. */
    readonly statsRemedy: TelemetryRemedy | null;
    /** Offered when the recent-logs panel fails because its source is not enabled. */
    readonly logsRemedy: TelemetryRemedy | null;
    readonly logsPreflight: TelemetryLogsPreflight | null;
    /** Whether Database Insights shows the "Top Queries" card (pg_stat_statements). */
    readonly hasTopQueriesPanel: boolean;
    /** What the assistant reads for these tabs, or null where it must not send this SQL to the engine. */
    readonly aiContextQueries: AiContextQueries | null;
    /** Custom labels for Database Insights' three built-in cards. */
    readonly insightsLabels?: Partial<InsightsLabels>;
    /** Extra cards rendered after the built-in ones in Database Insights. */
    readonly insightsCards?: readonly InsightsCardDef[];
    getConnectionStatsQuery(): string;
    parseConnectionStats(rows: TelemetryRow[]): ConnectionStats;
    getIndexReadRatioQuery(): string;
    parseIndexReadRatio(rows: TelemetryRow[]): number;
    getThroughputQuery(dbName: string): string;
    parseThroughput(rows: TelemetryRow[]): DatabaseThroughput;
    getRunningQueriesQuery(): string;
    parseRunningQueries(rows: TelemetryRow[], onlyIdle: boolean): RunningQuery[];
    getTerminateQuery(pid: number | string): string;
    getQueryStatsQuery(): string;
    parseQueryStats(rows: TelemetryRow[]): QueryStat[];
    getResetQueryStatsQuery(): string;
    getLogsQuery(): string;
    parseLogs(rows: TelemetryRow[]): LogEntry[];
}

declare class UnsupportedTelemetryProvider implements DialectProvider {
    private readonly dialectLabel;
    readonly supportsTelemetry = false;
    readonly supportsQueryStats = false;
    readonly supportsLogs = false;
    readonly showsBlockedBy = false;
    readonly statsRemedy: null;
    readonly logsRemedy: null;
    readonly logsPreflight: null;
    readonly hasTopQueriesPanel = false;
    readonly aiContextQueries: null;
    constructor(dialectLabel: string);
    private unsupported;
    getConnectionStatsQuery(): string;
    parseConnectionStats(_rows: TelemetryRow[]): ConnectionStats;
    getIndexReadRatioQuery(): string;
    parseIndexReadRatio(_rows: TelemetryRow[]): number;
    getThroughputQuery(_dbName: string): string;
    parseThroughput(_rows: TelemetryRow[]): DatabaseThroughput;
    getRunningQueriesQuery(): string;
    parseRunningQueries(_rows: TelemetryRow[], _onlyIdle: boolean): RunningQuery[];
    getTerminateQuery(_pid: number | string): string;
    getQueryStatsQuery(): string;
    parseQueryStats(_rows: TelemetryRow[]): QueryStat[];
    getResetQueryStatsQuery(): string;
    getLogsQuery(): string;
    parseLogs(_rows: TelemetryRow[]): LogEntry[];
}

export { UnsupportedTelemetryProvider };
export type { AiContextQueries, AiQueryStat, AiRunningQuery, ConnectionStats, DatabaseThroughput, DialectProvider, InsightsCardContent, InsightsCardDef, InsightsLabels, LogEntry, NumericValue, QueryStat, RunningQuery, TelemetryLogsPreflight, TelemetryRemedy };
