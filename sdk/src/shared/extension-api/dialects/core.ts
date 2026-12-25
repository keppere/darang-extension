import type { ConnectionConfig, DialectId, MssqlOptions } from '@shared/types/connection.types';
import type { IndexInfo } from '@shared/types/query.types';
import type { ExtensionManifest } from '../extension';
import type { ConnectErrorClassifier } from './connectError';
import type { DeepPartial } from './defineDialectCore';
import type { ConnectionCapabilities } from './connection';
import type { ConnectionDefaultsCapabilities } from './connectionDefaults';
import type { ExportCapabilities } from './export';
import type { IntrospectionLogCapabilities } from './introspectionLog';
import type { PreviewBuilder } from './previewSql';
import type { QueryExecutionCapabilities, QueryMode } from './queryExecution';
import type { SchemaCapabilities } from './schema';
import type { SqlSyntaxCapabilities } from './sqlSyntax';
import type { SqlValueStrategy } from './sqlValue';
import type { TableEditorCapabilities } from './tableEditor';
import type { DialectTerminology } from './terminology';
import type { TriggerEditorCapabilities } from './triggerEditor';
import type { ViewEditorCapabilities } from './viewEditor';

/** Result of parsing a pasted URI or connection string. Dialect packs may augment via declaration merging. */
export interface ParsedConnectionInfo {
  dialect?: DialectId;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl?: boolean;
  /** The URI's own sslmode, when it names one of the modes the form offers. */
  sslMode?: 'disable' | 'require' | 'verify-ca' | 'verify-full';
  caCertPath?: string;
  clientCertPath?: string;
  clientKeyPath?: string;
  filePath?: string;
  connectTimeoutSec?: number;
  mssqlOptions?: MssqlOptions;
  /** Why a URI of this dialect cannot be read, to show the user. Nothing else is filled in then. */
  problem?: string;
}

/** Pure connection-input parsing, description and draft-normalization rules contributed by a dialect pack. */
export interface DialectConnectionInput {
  /** Parses a pasted URI whose scheme this dialect owns; returns null otherwise, and `problem` for one it cannot read. */
  readonly parseUri?: (raw: string) => ParsedConnectionInfo | null;
  /** Parses a bare path by its extension. Asked only after every dialect's `parseUri`, because a scheme wins over an extension. */
  readonly parsePath?: (raw: string) => ParsedConnectionInfo | null;
  /** Writes the connection as a URI, for a dialect whose URIs the host's `user:password@host:port/database` cannot express.
   *  `password` is there only when the user asked for it. */
  readonly formatUri?: (config: Partial<ConnectionConfig>) => string;
  /** Prefixes of the `host:port/database` URI schemes that mean this dialect (`mariadb` covers `mariadb+srv://`). */
  readonly uriSchemes?: readonly string[];
  /** Recognises a pasted value no URI scheme claims (a plain `http(s)://` address), before the connection-string parser runs.
   *  Returns the draft fields to fill, or null. */
  readonly detectPaste?: (raw: string) => Partial<ConnectionConfig> | null;
  /** Short human description of a detected connection for the TypePicker hint. */
  readonly describeDetected?: (info: {
    host?: string;
    port?: number;
    database?: string;
    filePath?: string;
  }) => string;
  /** Extracts dialect-specific option fields from a `ParsedConnectionInfo` into a partial `ConnectionConfig`. */
  readonly extractParsedOptions?: (info: ParsedConnectionInfo) => Partial<ConnectionConfig>;
  /** Returns sanitized dialect option fields for saving a file-backed draft. */
  readonly sanitizeFileOptions?: (
    draft: Partial<ConnectionConfig>,
    inMemory: boolean
  ) => Partial<ConnectionConfig>;
  /** Returns the dialect's own option fields to save for a network draft (the form saves only the fields it knows
   *  otherwise). Every key it returns is owned by the form, so returning `undefined` clears a saved value. */
  readonly sanitizeNetworkOptions?: (draft: Partial<ConnectionConfig>) => Partial<ConnectionConfig>;
  /** What the dialect finds wrong with a network draft: messages by field of the Connection section (`host`, `port`,
   *  `user`, or a field of the dialect's own). They block saving and testing. */
  readonly validateNetwork?: (draft: Partial<ConnectionConfig>) => Record<string, string>;
  /** Merges dialect-specific prefill fields (a pasted URI's) onto the draft they are pasted into. */
  readonly mergePrefill?: (
    carried: Record<string, unknown>,
    prefill: Record<string, unknown>
  ) => Record<string, unknown>;
}

export interface DialectSettingsPageSpec {
  readonly intro: string;
  readonly terms: readonly string[];
}

/** Verdict returned by a dialect's query-mode read-only guard (`DialectCore.readOnlyGuard`). */
export interface ReadOnlyGuardVerdict {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface DialectCoreCaps<D extends string = DialectId> {
  readonly connection: ConnectionCapabilities;
  readonly connectionDefaults: ConnectionDefaultsCapabilities<D>;
  readonly schema: SchemaCapabilities;
  readonly sqlSyntax: SqlSyntaxCapabilities;
  readonly tableEditor: TableEditorCapabilities;
  readonly triggerEditor: TriggerEditorCapabilities;
  readonly viewEditor: ViewEditorCapabilities;
  readonly export: ExportCapabilities;
  readonly terminology: DialectTerminology;
  readonly queryExecution: QueryExecutionCapabilities;
  readonly introspectionLog: IntrospectionLogCapabilities;
}

export interface DialectCore<D extends string = DialectId> {
  readonly manifest: ExtensionManifest;
  readonly id: D;
  readonly caps: DialectCoreCaps<D>;
  readonly sqlValue: SqlValueStrategy;
  readonly previewBuilders: PreviewBuilder;
  readonly typeKeywords: readonly string[];
  readonly isPrimaryIndex: (index: IndexInfo) => boolean;
  /** Classifies dialect-specific connect/test errors onto staged connection-test steps. */
  readonly classifyConnectError?: ConnectErrorClassifier;
  readonly settingsPage: DialectSettingsPageSpec;
  /** Where the dialect sorts in the navigator's roots, the connection picker and the Settings and prompt lists. */
  readonly order: {
    readonly navigator: number;
    readonly picker: number;
    readonly settings: number;
  };
  readonly connectionInput?: DialectConnectionInput;
  /** Schema capabilities for a server whose version string names a variant (e.g. a fork with extra objects), or undefined. */
  readonly schemaForServer?: (serverVersion: string) => DeepPartial<SchemaCapabilities> | undefined;
  /** Whether this dialect's adapter implements `getConnectionNote`. */
  readonly providesConnectionNote?: true;
  /** Whether the server behind this dialect can be MariaDB. */
  readonly mayBeMariaDB?: true;
  /** Whether `WorkerProxyAdapter` asks this dialect's adapter for the connection's default schema. */
  readonly providesDefaultSchema?: true;
  /** Error code emitted when `import:native` rejects a zero-byte file. */
  readonly nativeImportEmptyFileErrorCode?: string;
  /**
   * Mode-specific read-only guard for non-SQL query modes in read-only contexts (widgets, AI).
   * Undefined means no verdict: a dialect that has an `sql` query mode is then judged by the host's SQL read-only
   * guard, and one that has none is refused.
   */
  readonly readOnlyGuard?: (query: string, mode: QueryMode) => ReadOnlyGuardVerdict | undefined;
  /** Redacts secret arguments from a query string before history, logs or assistant context. */
  readonly redactQuery?: (query: string, mode?: QueryMode) => string;
  /** Extra single-line comment prefixes active only in specific query modes (read by the tokenizer). */
  readonly queryModeLineCommentPrefixes?: Partial<Record<QueryMode, readonly string[]>>;
  /** Query modes whose grammar has no bind-parameter placeholders (e.g. a JSON request console). */
  readonly parameterlessQueryModes?: readonly QueryMode[];
}
