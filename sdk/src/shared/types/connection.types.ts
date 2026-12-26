// ──────────────────────────────────────────────
// Connection types shared between main and renderer
// ──────────────────────────────────────────────

/**
 * A dialect's id (`DialectCore.id`). Dialects are installed at runtime, so the
 * set is not known at build time: look a dialect up with `dialectCore(id)` and handle "not installed".
 */
export type DialectId = string;

/**
 * What this connection points at, as declared by the user. Purely advisory — it
 * changes how loudly the UI warns, never what the adapters are allowed to run.
 * A client that silently refused statements against a "production" connection
 * would be worse than one that warns: people would stop marking connections
 * honestly to get their work done.
 */
export type DbEnvironment = 'development' | 'staging' | 'production';

export interface ConnectionConfig {
  id: string;
  name: string;
  dialect: DialectId;
  host: string;
  port: number;
  user: string;
  password?: string;
  /**
   * Never save the password: it is asked for on connect and kept in memory by
   * the main process until the connection is closed.
   */
  askPassword?: boolean;
  database?: string;
  filePath?: string; // File-backed dialects only: absolute path to the database file, or ':memory:'
  /** Optional provider account identifier for API-token connections. */
  accountId?: string;
  /** Legacy: pins the connection to one remote database; the form no longer sets it. */
  databaseId?: string;
  /** API token credential for token-authenticated connections. */
  apiToken?: string;
  /** @deprecated Superseded by sslConfig; kept for reading connections saved before it existed.
   * When sslConfig is absent, true maps to sslConfig.mode 'require' without certificate validation. */
  ssl?: boolean;
  sslConfig?: SslConfig;
  sshTunnel?: SshTunnelConfig;
  /** Reach the database through a port-forward into a saved cluster. Not with `sshTunnel`. */
  kubeTunnel?: KubeTunnelConfig;
  /**
   * The real server name, set by the DB worker when it connects through a
   * tunnel (to 127.0.0.1) so TLS still verifies the real host. Never saved.
   */
  tlsServername?: string;
  /**
   * The private socket (Unix socket or Windows named pipe) a tunnel
   * listens on, set by the DB worker; the adapter connects there instead of
   * host:port. Never saved.
   */
  tunnelSocketPath?: string;
  projects?: Array<{ id: string; name: string }>;
  includeInDefault?: boolean;
  color?: string;
  /** Advisory environment tag. Absent means untagged, which is treated as development. */
  environment?: DbEnvironment;
  selectedDatabases?: string[];
  showSystemSchemas?: Record<string, boolean>;
  /** Whether internal catalog tables/objects are shown in the explorer tree. */
  showSystemObjects?: boolean;
  /** Server dialects: seconds to wait for the server before giving up. Default 10. */
  connectTimeoutSec?: number;
  /** Session settings, for dialects that have them. */
  pgOptions?: PgSessionOptions;
  /** SQL Server options. */
  mssqlOptions?: MssqlOptions;
}

export interface MssqlOptions {
  /** SQL Server named instance, e.g. SQLEXPRESS. Empty for default instance. */
  instanceName?: string;
  /** Authentication type. In 2a: 'sql' (default). In 2b: 'ntlm'. In 6: 'entra-*'. */
  authType?: 'sql' | 'ntlm' | 'entra-password' | 'entra-service-principal' | 'entra-interactive';
  /** Windows domain for NTLM auth. */
  domain?: string;
  /** Azure tenant ID (reserved for Phase 6). */
  tenantId?: string;
  /** Azure client ID (reserved for Phase 6). */
  clientId?: string;
  /** Whether the server is Azure SQL Database (EngineEdition 5), disabling USE. Auto-detected if undefined. */
  isAzure?: boolean;
  /** TDS 8 / Encrypt = Strict mode (requires TLS 1.3). Default false. */
  strictTds?: boolean;
  /** Packet size in bytes (default 4096). */
  packetSize?: number;
  /** Application name reported in sys.dm_exec_sessions. Default 'Darang'. */
  applicationName?: string;
  /** Route to a readable secondary in an Always On availability group. */
  readOnlyIntent?: boolean;
  /** Always On: retry other IPs in the listener's DNS record on connect failure. */
  multiSubnetFailover?: boolean;
  /** Seconds before a user batch is cancelled (tedious per-request timeout). 0/undefined = no
   *  limit, matching SSMS. Catalog/internal reads are never subject to this. */
  requestTimeoutSec?: number;
}

export interface PgSessionOptions {
  /** Seconds before a statement the user runs is cancelled. The explorer's own queries aren't limited. */
  statementTimeoutSec?: number;
  /** `application_name`, as seen in pg_stat_activity. */
  applicationName?: string;
  /** The session's `search_path`, e.g. `"$user", public`. */
  searchPath?: string;
}

/**
 * SSL/TLS connection mode, mirroring libpq's sslmode values that matter for a
 * desktop client: 'disable' (no TLS), 'require' (encrypted, no certificate validation —
 * matches the legacy boolean's behavior), 'verify-ca' (validate the server cert against
 * caCertPath), 'verify-full' (verify-ca plus hostname matching).
 */
export interface SslConfig {
  mode: 'disable' | 'require' | 'verify-ca' | 'verify-full';
  /** Absolute path to a CA certificate bundle — required for verify-ca/verify-full */
  caCertPath?: string;
  /** Absolute path to a client certificate — for mutual TLS */
  clientCertPath?: string;
  /** Absolute path to the client certificate's private key — for mutual TLS */
  clientKeyPath?: string;
}

/**
 * Reach the database through a saved remote host (and its jump hosts). The tunnel
 * is non-interactive: the host key must already be trusted and credentials
 * saved.
 */
export interface SshTunnelConfig {
  hostId: string;
}

/**
 * Reach the database through a port-forward to a Service or pod of a saved cluster
 * `host` is still the database's name as the cluster knows it (it is what
 * TLS verifies); the port is the Service's (or the pod's) port, as written here.
 */
export interface KubeTunnelConfig {
  clusterId: string;
  namespace: string;
  kind: 'service' | 'pod';
  name: string;
  port: number | string;
}

/** What a saved item goes through to reach its server: at most one of them. */
export type TunnelRoute = Pick<ConnectionConfig, 'sshTunnel' | 'kubeTunnel'>;

export interface ConnectionState {
  config: ConnectionConfig;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  /**
   * Machine-readable reason, when there is one: `PASSWORD_REQUIRED` from the
   * main process, `PASSWORD_CANCELLED` when the user dismissed the prompt.
   */
  errorCode?: string;
  version?: string;
  defaultSchema?: string;
  connectedAt?: number;
  /**
   * True when the server connection was lost after being connected.
   */
  lost?: boolean;
}

export interface DbServerStats {
  host: string;
  networkType: string;
  connected: string;
  realHostname: string;
  serverOs: string;
  serverVersion: string;
  port: number;
  compressedProtocol: string;
  unicodeEnabled: string;
  sslEnabled: string;
  clientVersion: string;
  uptime: string;
  uptimeSeconds: number;
  threads: number;
  questions: number;
  slowQueries: number;
  opens: number;
  flushTables: number;
  openTables: number;
  queriesPerSecondAvg: number;
  serverTime: string;
  serverTimeMs: number;
}
