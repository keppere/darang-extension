// ──────────────────────────────────────────────
// ElasticsearchAdapterCore — connection lifecycle, ping, transactions (no-ops),
// error enrichment, and dialect helpers.
// ──────────────────────────────────────────────

import { Client, type estypes } from '@elastic/elasticsearch';
import * as fs from 'fs';
import type * as tls from 'tls';
import type { ConnectionConfig, DbServerStats } from '@shared/types/connection.types';
import { quoteIdentifier as sharedQuoteIdentifier } from '@host/shared/sql';
import { errorMessage } from '@shared/utils/errors';
import { EsSerializer } from './esSerializer';

export interface EsErrorCause {
  type?: string;
  reason?: string;
  root_cause?: EsErrorCause[];
  caused_by?: EsErrorCause;
}

export interface EsErrorBody {
  error?: string | EsErrorCause;
  status?: number;
  result?: string;
  found?: boolean;
}

/** What the Elasticsearch client attaches to a request error, in either of its two layouts. */
export interface EsHttpError {
  message?: string;
  body?: string | EsErrorBody;
  meta?: { body?: string | EsErrorBody; statusCode?: number };
  statusCode?: number;
  _enriched?: boolean;
}

/**
 * Unwraps Elasticsearch JSON error bodies ({ error: { type, reason, root_cause: [...] } })
 * into consistent, readable diagnostic messages, mirroring how enrichPgError works for Postgres.
 */
export function enrichEsError(err: unknown): unknown {
  if (!err || typeof err !== 'object') return err;
  const e = err as EsHttpError;
  if (e._enriched) return err;

  let body = e.body ?? e.meta?.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      // not json
    }
  }

  if (body && typeof body === 'object' && body.error) {
    const esErr = body.error;
    const lines: string[] = [];

    if (typeof esErr === 'string') {
      lines.push(esErr);
    } else if (typeof esErr === 'object') {
      const mainMsg = esErr.reason || esErr.type || e.message || 'Elasticsearch error';
      const typePrefix = esErr.type && esErr.reason ? `[${esErr.type}] ` : '';
      lines.push(`${typePrefix}${mainMsg}`);

      if (Array.isArray(esErr.root_cause)) {
        for (const rc of esErr.root_cause) {
          if (rc && (rc.reason !== esErr.reason || rc.type !== esErr.type)) {
            const rcType = rc.type ? `[${rc.type}] ` : '';
            lines.push(`ROOT CAUSE: ${rcType}${rc.reason || ''}`);
          }
        }
      }

      if (esErr.caused_by && typeof esErr.caused_by === 'object') {
        const cbType = esErr.caused_by.type ? `[${esErr.caused_by.type}] ` : '';
        lines.push(`CAUSED BY: ${cbType}${esErr.caused_by.reason || ''}`);
      }
    }

    const statusCode = e.statusCode ?? e.meta?.statusCode ?? body.status;
    const statusSuffix = statusCode ? ` (HTTP ${statusCode})` : '';
    e.message = `${lines.join('\n')}${statusSuffix}`;
  }

  e._enriched = true;
  return err;
}

export interface EsHit {
  _id?: unknown;
  _index?: unknown;
  _routing?: unknown;
  _score?: unknown;
  _seq_no?: unknown;
  _primary_term?: unknown;
  _source?: unknown;
  fields?: unknown;
}

/** The parts of a `_search` response that become rows. */
export interface EsSearchBody {
  hits?: { hits?: EsHit[]; total?: number | { value?: number } };
  aggregations?: Record<string, unknown>;
}

export interface EsAggregation {
  buckets?: unknown;
}

export function isSearchBody(res: unknown): res is EsSearchBody {
  return typeof res === 'object' && res !== null;
}

export function isAggregation(value: unknown): value is EsAggregation {
  return typeof value === 'object' && value !== null;
}

export function isGenericBody(res: unknown): res is { items?: unknown } {
  return typeof res === 'object' && res !== null;
}

/** An ES|QL `format=json` response: columns plus one array of values per row. */
export interface EsqlResponse {
  columns?: Array<{ name: string; type: string }>;
  values?: unknown[][];
}

/**
 * Resolves the Elasticsearch cluster node URL from the connection config.
 * Preserves schemes and paths when provided in config.host, while ensuring
 * that the configured port (or default 9200) is always applied rather than
 * silently defaulting to port 443 or 80 when a protocol is present without an explicit port.
 *
 * Userinfo (user:password@) in host is omitted from the URL origin since credentials
 * are configured separately through adapter auth options.
 */
export function buildElasticsearchNode(config: {
  host?: string;
  port?: number;
  ssl?: boolean;
}): string {
  const protocol = config.ssl ? 'https' : 'http';
  const defaultPort = 9200;
  const port = config.port || defaultPort;
  let rawHost = config.host?.trim() || 'localhost';

  if (
    rawHost.includes(':') &&
    !rawHost.startsWith('[') &&
    !rawHost.includes('://') &&
    rawHost.split(':').length > 2
  ) {
    rawHost = `[${rawHost}]`;
  }

  try {
    const hasScheme = /^https?:\/\//i.test(rawHost);
    const url = new URL(hasScheme ? rawHost : `${protocol}://${rawHost}`);

    if (config.port) {
      url.port = String(config.port);
    } else if (!url.port) {
      url.port = String(defaultPort);
    }

    if (config.ssl !== undefined) {
      url.protocol = `${protocol}:`;
    }

    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${path}${url.search}`;
  } catch {
    const strippedHost = rawHost.replace(/:\d+$/, '');
    const hasScheme = /^https?:\/\//i.test(strippedHost);
    return hasScheme ? `${strippedHost}:${port}` : `${protocol}://${strippedHost}:${port}`;
  }
}

export class ElasticsearchAdapterCore {
  readonly dialect = 'elasticsearch' as const;

  client: Client | null = null;
  config: ConnectionConfig | null = null;
  clusterName = '';
  serverVersion = '';
  activeQueries: Map<string, AbortController> = new Map();
  untrackedControllers: Set<AbortController> = new Set();

  async cancelQuery(queryId: string): Promise<boolean> {
    const controller = this.activeQueries.get(queryId);
    if (!controller) {
      return false;
    }
    if (controller.signal.aborted) {
      return false;
    }
    try {
      controller.abort();
      return true;
    } catch {
      return false;
    }
  }

  async terminate(): Promise<void> {
    for (const controller of this.activeQueries.values()) {
      try {
        controller.abort();
      } catch {
        // swallow errors
      }
    }
    for (const controller of this.untrackedControllers) {
      try {
        controller.abort();
      } catch {
        // swallow errors
      }
    }
  }

  async connect(config: ConnectionConfig, password: string): Promise<void> {
    this.config = config;

    const node = buildElasticsearchNode(config);

    let tlsOpts: tls.ConnectionOptions | undefined;
    if (config.sslConfig) {
      const { mode, caCertPath, clientCertPath, clientKeyPath } = config.sslConfig;
      if (mode !== 'disable') {
        tlsOpts = {
          rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full',
          ...(mode === 'verify-ca' && { checkServerIdentity: () => undefined })
        };
        try {
          if (caCertPath) tlsOpts.ca = fs.readFileSync(caCertPath, 'utf8');
          if (clientCertPath) tlsOpts.cert = fs.readFileSync(clientCertPath, 'utf8');
          if (clientKeyPath) tlsOpts.key = fs.readFileSync(clientKeyPath, 'utf8');
        } catch (err) {
          throw new Error(`Failed to read SSL certificate file: ${errorMessage(err)}`);
        }
      }
    } else if (config.ssl) {
      tlsOpts = { rejectUnauthorized: false };
    }

    const auth =
      config.user || password
        ? {
            username: config.user || '',
            password: password || ''
          }
        : undefined;

    this.client = new Client({
      node,
      auth,
      tls: tlsOpts,
      Serializer: EsSerializer,
      // A request whose answer was lost may have been carried out: sent again, it writes twice.
      maxRetries: 0
    });

    try {
      // Not `ping`: the answer to its HEAD request has no body to say why a sign-in was refused.
      const info = await this.client.info();
      this.clusterName = info.cluster_name ?? '';
      this.serverVersion = info.version?.number ?? '';
    } catch (err) {
      await this.disconnect();
      throw enrichEsError(err);
    }
  }

  async disconnect(): Promise<void> {
    await this.terminate();
    this.activeQueries.clear();
    this.untrackedControllers.clear();
    if (this.client) {
      try {
        await this.client.close();
      } catch {
        // ignore
      }
      this.client = null;
      this.config = null;
      this.clusterName = '';
      this.serverVersion = '';
    }
  }

  async ping(): Promise<boolean> {
    if (!this.client) return false;
    try {
      const ok = await this.client.ping();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  async getVersion(): Promise<string> {
    if (this.serverVersion) {
      return this.serverVersion;
    }
    const client = this.requireClient();
    try {
      const info = await client.info();
      const version = info?.version?.number || '';
      if (version) {
        this.serverVersion = version;
        return version;
      }
    } catch {
      // Fall back to Unknown if the cluster info endpoint fails
    }
    return 'Unknown';
  }

  // ── Transactions ──────────────────────────
  // Elasticsearch has no multi-document transactions. The DatabaseAdapter interface
  // requires these methods, so they are implemented as immediately-resolving no-ops.

  async beginTransaction(_database?: string): Promise<void> {
    // Immediately resolving no-op
  }

  async commit(): Promise<void> {
    // Immediately resolving no-op
  }

  async rollback(): Promise<void> {
    // Immediately resolving no-op
  }

  // ── Dialect Helpers ───────────────────────

  quoteIdentifier(name: string): string {
    return sharedQuoteIdentifier(name, 'elasticsearch');
  }

  getTypeKeywords(): string[] {
    return [
      'text',
      'keyword',
      'long',
      'integer',
      'short',
      'byte',
      'double',
      'float',
      'date',
      'boolean',
      'object',
      'nested',
      'geo_point',
      'ip'
    ];
  }

  async getServerStats(_database?: string): Promise<DbServerStats> {
    const client = this.requireClient();

    let info: Partial<estypes.InfoResponse> = {};
    let health: Partial<estypes.ClusterHealthResponse> = {};
    let nodeStats: Partial<estypes.NodesStatsResponse> = {};

    try {
      [info, health, nodeStats] = await Promise.all([
        client.info().catch(() => ({})),
        client.cluster.health().catch(() => ({})),
        client.nodes.stats({ metric: 'jvm' }).catch(() => ({}))
      ]);
    } catch {
      // Best-effort stats
    }

    const firstNode = nodeStats?.nodes ? Object.values(nodeStats.nodes)[0] : null;
    const uptimeMillis = firstNode?.jvm?.uptime_in_millis || 0;
    const uptimeSeconds = Math.floor(uptimeMillis / 1000);
    const hours = Math.floor(uptimeSeconds / 3600);
    const minutes = Math.floor((uptimeSeconds % 3600) / 60);
    const uptime = `${hours}h ${minutes}m`;

    const clusterStatus = (health?.status || 'unknown').toUpperCase();

    return {
      host: this.config?.host || 'localhost',
      networkType: 'HTTP/REST',
      connected: `Yes (${clusterStatus})`,
      realHostname: info?.name || this.clusterName || 'Elasticsearch Node',
      serverOs: info?.version?.build_type
        ? `Elasticsearch (${info.version.build_type})`
        : 'Elasticsearch',
      serverVersion: info?.version?.number || this.serverVersion || '8.x',
      port: this.config?.port || 9200,
      compressedProtocol: 'No',
      unicodeEnabled: 'Yes (UTF-8)',
      sslEnabled: this.config?.ssl ? 'Yes' : 'No',
      clientVersion: '@elastic/elasticsearch 8.x',
      uptime,
      uptimeSeconds,
      threads: health?.number_of_nodes || 1,
      questions: health?.active_primary_shards || 0,
      slowQueries: 0,
      opens: health?.unassigned_shards || 0,
      flushTables: 0,
      openTables: health?.active_shards || 0,
      queriesPerSecondAvg: 0,
      serverTime: new Date().toISOString(),
      serverTimeMs: Date.now()
    };
  }

  // ── Internal Helpers ──────────────────────

  requireClient(): Client {
    if (!this.client) {
      throw new Error('Elasticsearch adapter not connected. Call connect() first.');
    }
    return this.client;
  }

  declare getDatabases: () => Promise<string[]>;
}
