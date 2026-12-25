import type { ConnectionConfig } from '@shared/types/connection.types';

/**
 * Per-dialect description of how a connection is addressed and authenticated. Replaces
 * scattered `dialect === 'x'` checks in the connection dialog's kinds and sections, and
 * connectionString.ts with one object each reads.
 */
export interface ConnectionCapabilities {
  /** Which set of fields the connection dialog shows: network host/port/user/password,
   *  a local file picker, or API credentials (an API token with an optional
   *  account id, not a host/port connection). */
  connectionShape: 'network' | 'file' | 'api-token';
  /** Default port to prefill when switching to this dialect in the connection form. Null for
   *  non-network shapes. */
  defaultPort: number | null;
  /** The user a fresh connection starts with ('' when none). */
  defaultUser: string;
  /** URI scheme used by parseConnectionString/formatConnectionString (e.g.
   *  "sqlserver"). Null when this dialect isn't representable as a network URI. */
  connectionStringProtocol: string | null;
  /** Whether this dialect gets the richer SSL Mode dropdown (disable/require/verify-ca/
   *  verify-full) plus CA/client-cert/client-key fields, vs a plain "Use SSL" checkbox with no
   *  cert fields. Today this reflects Postgres-only UI construction (mirroring libpq's sslmode
   *  values), not a genuine driver limitation — the mysql2 driver also supports client-cert TLS
   *  the form doesn't expose yet. Only meaningful when connectionShape === 'network'. */
  supportsRichSslConfig: boolean;
  /** Whether this dialect's adapter implements `getServerStats` (uptime / server time /
   *  connection counts). False for file engines — the StatusBar skips
   *  the poll entirely rather than logging a "not implemented" error on every connect. */
  supportsServerStats: boolean;
  /** Whether the connection can go through a saved remote host.
   *  Only for a plain TCP wire protocol: an HTTP API behind a proxy routes on the Host header, which a
   *  local tunnel would change. */
  supportsSshTunnel: boolean;
  /** How the dialect's engine enforces read-only execution: `transaction` = the engine rejects
   *  writes inside a READ ONLY transaction (e.g. BEGIN READ ONLY); `connection` = a read-only
   *  connection handle (embedded file engines); `none` = the engine has no such switch and read-only execution
   *  relies on the lexical guard (SQL Server, hosted file engines, search engines). */
  nativeReadOnlyMode: 'transaction' | 'connection' | 'none';
  /** Whether the server has a database namespace a connection can open on connect, so the form offers a
   *  "Default database" and a test has a `database` step. False for an engine with indices, not
   *  databases). The file and API shapes read true: their sections and test steps never reach this field. */
  hasDatabases: boolean;
  /** What the "Default database" field shows while empty. */
  defaultDatabasePlaceholder: string;
  /** Which sign-in the connection needs, from its saved or drafted fields (SQL Server's auth type changes it). */
  credentials: (input: CredentialsInput) => CredentialRequirement;
  /** How the connection finds its servers, from its saved or drafted fields. */
  addressing: (input: Partial<ConnectionConfig>) => NetworkAddressing;
  /** Whether a "connect timeout" is saved and applied to this dialect's connection. */
  supportsConnectTimeout: boolean;
  /** The `ConnectionConfig` field holding this dialect's session options bag (`null` when it has none). */
  optionsKey: 'pgOptions' | 'mssqlOptions' | null;
  /** The `ConnectionConfig` field holding a file dialect's open options (`null` for the other shapes). */
  fileOptionsKey: FileOptionsKey | null;
  /** Whether the host may name an instance (`host\instance`), kept in `mssqlOptions.instanceName`; such a
   *  connection cannot go through a tunnel, which needs an explicit port. */
  supportsNamedInstance: boolean;
  /** Databases the engine creates for itself, hidden from the "Databases" picker until the user asks for them. */
  systemDatabases: readonly string[];
  /** Whether "show system schemas" is a per-database choice (each database has its own `pg_catalog`). */
  systemSchemasPerDatabase: boolean;
  /** Scheme written instead of `connectionStringProtocol` when TLS is on (`https` for an engine that speaks REST), or `null`. */
  connectionStringSecureProtocol: string | null;
  /** What a connection row shows as its short subtitle: the stored database name, or the file the connection opens. */
  connectionLabelSource: 'database' | 'file-path';
}

/**
 * Extension file-options bag keys on `ConnectionConfig`, registered by dialect packs via
 * `declare module '@host/shared/dialects/connection'`.
 */
export interface ExtensionFileOptionsKeys {}

export type FileOptionsKey = keyof ExtensionFileOptionsKeys;

/** What signing in asks of the user, as `ConnectionCapabilities.credentials` answers it. */
interface CredentialRequirement {
  /** `required` = an empty user fails validation; `optional` = the field is shown and may stay empty;
   *  `none` = there is no user to enter (a file, an API token, or an auth mode that signs in without one). */
  user: 'required' | 'optional' | 'none';
  /** True when nothing is ever typed or asked for as a password, so "ask every time" has nothing to ask. */
  passwordless: boolean;
}

/** A saved connection or a dialog draft, read for its credential requirements. */
type CredentialsInput = Partial<ConnectionConfig>;

/**
 * - `host`: one host and its port.
 * - `hosts`: Host and Port, and more servers the dialect keeps in its own options. One that answers is enough.
 * - `lookup`: Host is a DNS name that lists the servers (SRV), so there is no port.
 *
 * Only `host` can go through a tunnel, which leads to one address.
 */
export type NetworkAddressing = 'host' | 'hosts' | 'lookup';

export type NativeReadOnlyMode = ConnectionCapabilities['nativeReadOnlyMode'];
