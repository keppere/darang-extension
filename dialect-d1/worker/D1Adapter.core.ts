// ──────────────────────────────────────────────
// D1AdapterCore — connection lifecycle, HTTP transport, database routing and dialect helpers
// shared by every other D1Adapter.*.ts file. D1 has no persistent socket: every operation is an
// independent authenticated HTTPS request to Cloudflare's D1 REST API, so "connect" resolves which
// accounts and databases the API token can reach, and every other file's methods call
// `this.execute(database, sql, params)` per statement, and `executeAtomically` for a change of several.
//
// One connection exposes many databases. The query endpoint is per database
// (`/accounts/{account}/d1/database/{uuid}/query`), so `databases` maps the name the explorer shows
// to the account and UUID behind it, and `execute` picks the URL from the `database` argument every
// adapter method already receives.
//
// Every other file's methods are typed `this: D1Adapter` (the fully composed class from
// D1Adapter.ts) and rely on this class for connection state.
// ──────────────────────────────────────────────

import type { ConnectionConfig } from '@shared/types/connection.types';
import { errorMessage } from '@shared/utils/errors';
import { assertFits, bindStatement, NO_TRANSACTIONS, type D1Statement } from './statement';

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

/** How long a listing is trusted: `connect()` plus the explorer's first call is one listing, not two. */
const LISTING_TTL_MS = 15_000;
/** How long a name that was not found is remembered, so a stale tab cannot re-list on every call. */
const UNKNOWN_NAME_TTL_MS = 30_000;
/** Stops a misbehaving API from paging forever. */
const MAX_PAGES = 200;

/** Cloudflare account ids are 32 hex characters; D1 database ids are UUIDs. */
const ID_PATTERN = /^[0-9a-f-]{32,36}$/i;

/**
 * The API address, `DARANG_CLOUDFLARE_API_BASE` when it points at this machine (a local mock server
 * for e2e). The main process only passes the variable to the worker in an unpackaged build
 * (`WorkerProxyAdapter`); the loopback check here is the second lock, because this address receives
 * the API token.
 */
export function cloudflareApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.DARANG_CLOUDFLARE_API_BASE;
  if (!override) return CLOUDFLARE_API_BASE;
  try {
    const url = new URL(override);
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (url.protocol === 'http:' && loopback) return override.replace(/\/+$/, '');
  } catch {
    // Not a URL: fall through to the real API.
  }
  return CLOUDFLARE_API_BASE;
}

interface D1Meta {
  duration?: number;
  rows_read?: number;
  rows_written?: number;
  last_row_id?: number;
  changes?: number;
}

export interface D1QueryResult {
  success: boolean;
  results: Record<string, unknown>[];
  meta?: D1Meta;
}

/** The id of an inserted row, or nothing when it came rounded: it would lead the next edit to another row. */
export const exactRowId = (id: number | undefined): number | undefined =>
  Number.isSafeInteger(id) ? id : undefined;

/** A result with its columns: an empty one has them too, and two of one name stay apart. */
export interface D1RawResult {
  success: boolean;
  results: { columns: string[]; rows: unknown[][] };
  meta?: D1Meta;
}

interface D1ApiError {
  code: number;
  message: string;
}

interface D1ResultInfo {
  page?: number;
  per_page?: number;
  total_pages?: number;
}

interface D1ApiResponse<T> {
  success: boolean;
  result: T;
  result_info?: D1ResultInfo;
  errors: D1ApiError[];
  messages: D1ApiError[];
}

interface D1AdapterError extends Error {
  code?: string;
  cause?: unknown;
}

interface CloudflareAccount {
  id: string;
  name: string;
}

/** What the list endpoint returns per database. It names the UUID `uuid`; `id` is read as a fallback. */
interface D1DatabaseSummary {
  uuid?: string;
  id?: string;
  name?: string;
}

/** Where a database lives. */
interface D1Target {
  accountId: string;
  /** The database UUID. */
  id: string;
  /** The D1 name, without any account qualifier. */
  name: string;
}

const encode = (segment: string) => encodeURIComponent(segment);

/** A name safe to put inside a database identifier: the navigator splits on `/`, `::` is the schema separator. */
function sanitizeAccountName(name: string): string {
  return name.replace(/\//g, '-').replace(/:{2,}/g, ':').trim();
}

function httpError(message: string, status: number, cause?: unknown): D1AdapterError {
  const err: D1AdapterError = new Error(message);
  err.code = `D1_HTTP_${status}`;
  if (cause !== undefined) err.cause = cause;
  return err;
}

function apiErrorMessage(errors: D1ApiError[] | undefined, status: number): string {
  const text = errors?.map(e => e.message).join('; ');
  if (!text) return `Cloudflare API request failed (HTTP ${status})`;
  // Cloudflare names a JavaScript API that only a Worker has.
  return text.includes('state.storage.transaction()') ? NO_TRANSACTIONS : text;
}

function httpStatusOf(err: unknown): number | undefined {
  const code = (err as D1AdapterError | undefined)?.code;
  const match = typeof code === 'string' ? code.match(/^D1_HTTP_(\d{3})$/) : null;
  return match ? Number(match[1]) : undefined;
}

export class D1AdapterCore {
  readonly dialect = 'd1' as const;

  apiToken = '';
  /** The Account ID the user typed. Empty means "every account the token can see". */
  private configuredAccountId = '';
  /** Only connections saved before multi-database support carry one: they stay pinned to it. */
  private pinnedDatabaseId = '';

  /** Database name (as the explorer shows it) → where it lives. Built in sorted order. */
  private databases = new Map<string, D1Target>();
  private accounts: CloudflareAccount[] = [];
  private listedAt = 0;
  private skippedAccounts: string[] = [];
  private refreshing: Promise<void> | null = null;
  private readonly unknownUntil = new Map<string, number>();

  /** See D1Adapter.transaction.ts for how these are used. */
  inTransaction = false;
  txBuffer: D1Statement[] = [];
  txDatabase: string | undefined;
  /** The bound database's account and UUID, so two spellings of one name agree. */
  txKey: string | undefined;

  private inFlightControllers = new Set<AbortController>();
  readonly activeQueries = new Map<string, AbortController>();

  // ── Connection ────────────────────────────

  async connect(config: ConnectionConfig, _password: string): Promise<void> {
    const token = config.apiToken?.trim();
    if (!token) {
      throw new Error('Cloudflare D1 connections require an API token.');
    }
    const accountId = config.accountId?.trim() ?? '';
    const databaseId = config.databaseId?.trim() ?? '';
    if (accountId && !ID_PATTERN.test(accountId)) {
      throw new Error('The Cloudflare Account ID should be 32 hexadecimal characters.');
    }
    if (databaseId && !ID_PATTERN.test(databaseId)) {
      throw new Error('The D1 database ID should be a UUID.');
    }
    this.apiToken = token;
    this.configuredAccountId = accountId;
    this.pinnedDatabaseId = databaseId;
    this.databases = new Map();
    this.unknownUntil.clear();

    // Doubles as the "test connection" check: resolving the accounts and databases proves the
    // token, and surfaces auth and permission errors now rather than on the first query.
    await this.refreshDatabases();
  }

  async disconnect(): Promise<void> {
    this.abortAllInFlight();
  }

  async ping(): Promise<boolean> {
    try {
      // A call any token that can use D1 may make, against an account known to hold a database (the
      // first account may be one the token cannot list).
      const known = [...this.databases.values()][0];
      const accountId = known?.accountId ?? this.accounts[0]?.id;
      if (!accountId) return false;
      const path = this.pinnedDatabaseId
        ? `/accounts/${encode(accountId)}/d1/database/${encode(known?.id ?? this.pinnedDatabaseId)}`
        : `/accounts/${encode(accountId)}/d1/database?per_page=1`;
      await this.cloudflareFetch(path, { method: 'GET' });
      return true;
    } catch {
      return false;
    }
  }

  /** Aborts all in-flight requests client-side. Cannot cancel execution once Cloudflare has it. */
  async terminate(): Promise<void> {
    this.abortAllInFlight();
  }

  /**
   * Cancel the one running query that was started with `opts.queryId === queryId`, and nothing
   * else on this connection (unlike `terminate()`, which cancels everything). Resolves `true`
   * when a running query was found and a cancel was issued, `false` when the id is unknown or the
   * query already finished. Never rejects for an unknown id. The cancelled `query()` rejects with
   * an error whose `code` is `'ECANCEL'`.
   */
  async cancelQuery(queryId: string): Promise<boolean> {
    const controller = this.activeQueries.get(queryId);
    if (!controller || controller.signal.aborted) return false;
    try {
      controller.abort();
      return true;
    } catch {
      return false;
    }
  }

  private abortAllInFlight(): void {
    for (const controller of this.inFlightControllers) {
      controller.abort();
    }
    this.inFlightControllers.clear();
    for (const controller of this.activeQueries.values()) {
      controller.abort();
    }
  }

  async getVersion(): Promise<string> {
    return 'Cloudflare D1 (SQLite)';
  }

  /** What the connection dialog's test shows next to "connected": how much the token reaches. */
  async getConnectionNote(): Promise<string> {
    const count = this.databases.size;
    const accounts = this.accounts.length - this.skippedAccounts.length;
    let note = `Found ${count} database${count === 1 ? '' : 's'}`;
    if (!this.pinnedDatabaseId && accounts > 1) note += ` in ${accounts} accounts`;
    note += '.';
    if (this.skippedAccounts.length > 0) {
      note += ` Skipped ${this.skippedAccounts.join(', ')}: the token cannot list its D1 databases.`;
    }
    return note;
  }

  // ── Databases ─────────────────────────────

  /** The databases this connection reaches, sorted. Served from the last listing while it is fresh. */
  async listDatabaseNames(): Promise<string[]> {
    const stale = Date.now() - this.listedAt >= LISTING_TTL_MS;
    if (stale && !this.pinnedDatabaseId) await this.refreshDatabases();
    return [...this.databases.keys()];
  }

  /** The database name when the connection reaches exactly one, otherwise ''. */
  defaultDatabaseName(): string {
    return this.databases.size === 1 ? [...this.databases.keys()][0] : '';
  }

  /** Re-lists accounts and databases. Concurrent callers share one listing. */
  private refreshDatabases(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.loadScope().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async loadScope(): Promise<void> {
    const accounts = await this.resolveAccounts();
    const skipped: string[] = [];
    const found: Array<D1Target & { accountName: string }> = [];

    if (this.pinnedDatabaseId) {
      let firstError: unknown;
      for (const account of accounts) {
        try {
          const res = await this.cloudflareFetch(
            `/accounts/${encode(account.id)}/d1/database/${encode(this.pinnedDatabaseId)}`,
            { method: 'GET' }
          );
          const meta = res.result as { name?: string } | null;
          found.push({
            accountId: account.id,
            accountName: account.name,
            id: this.pinnedDatabaseId,
            name: meta?.name || this.pinnedDatabaseId
          });
          break;
        } catch (err) {
          firstError ??= err;
        }
      }
      if (found.length === 0) {
        throw firstError ?? new Error('That D1 database was not found in the account.');
      }
    } else {
      const listings = await Promise.allSettled(
        accounts.map(account =>
          this.fetchAllPages<D1DatabaseSummary>(`/accounts/${encode(account.id)}/d1/database`, 100)
        )
      );
      let firstError: unknown;
      listings.forEach((listing, i) => {
        const account = accounts[i];
        if (listing.status === 'rejected') {
          firstError ??= listing.reason;
          skipped.push(account.name || account.id);
          return;
        }
        for (const item of listing.value) {
          const id = item.uuid ?? item.id;
          if (!id || !item.name) continue;
          found.push({ accountId: account.id, accountName: account.name, id, name: item.name });
        }
      });
      if (skipped.length === accounts.length) throw firstError;
    }

    // Several accounts in scope: qualify every name with its account, which also keeps two
    // accounts' same-named databases apart. One account: the plain name, as it always was.
    const qualify = accounts.length > 1 && !this.pinnedDatabaseId;
    const labels = qualify ? this.accountLabels(accounts) : new Map<string, string>();
    const entries = found
      .map(target => ({
        display: qualify ? `${target.name} (${labels.get(target.accountId)})` : target.name,
        target: { accountId: target.accountId, id: target.id, name: target.name }
      }))
      .sort((a, b) => (a.display < b.display ? -1 : a.display > b.display ? 1 : 0));

    this.databases = new Map(entries.map(e => [e.display, e.target]));
    this.accounts = accounts;
    this.skippedAccounts = skipped;
    this.listedAt = Date.now();
  }

  /** The accounts to look at: the configured one, or every account the token can list (sorted by id). */
  private async resolveAccounts(): Promise<CloudflareAccount[]> {
    if (this.configuredAccountId) return [{ id: this.configuredAccountId, name: '' }];

    let listed: Array<{ id?: string; name?: string }>;
    try {
      listed = await this.fetchAllPages<{ id?: string; name?: string }>('/accounts', 50);
    } catch (err) {
      if (httpStatusOf(err) === 403) {
        if (/invalid access token/i.test(errorMessage(err))) {
          throw httpError(
            'Cloudflare does not know this API token. Check it, or make a new one.',
            403,
            err
          );
        }
        throw httpError(
          'This token cannot list Cloudflare accounts. Enter the Account ID, or give the token the "Account Settings: Read" permission.',
          403,
          err
        );
      }
      throw err;
    }
    const accounts = listed
      .filter((a): a is { id: string; name?: string } => !!a.id)
      .map(a => ({ id: a.id, name: a.name ?? '' }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (accounts.length === 0) {
      throw new Error('This token cannot see any Cloudflare account. Enter the Account ID.');
    }
    return accounts;
  }

  /** account id → the name shown after a database. Accounts sharing a name all get an id suffix. */
  private accountLabels(accounts: CloudflareAccount[]): Map<string, string> {
    const names = accounts.map(a => sanitizeAccountName(a.name) || a.id.slice(0, 6));
    const labels = new Map<string, string>();
    accounts.forEach((account, i) => {
      const shared = names.filter(n => n === names[i]).length > 1;
      labels.set(account.id, shared ? `${names[i]} #${account.id.slice(0, 6)}` : names[i]);
    });
    return labels;
  }

  /**
   * Which database a `database` argument means. Order: the exact name, a bare D1 name that is
   * unique across the accounts, one re-listing, then (only for the legacy `'main'` the explorer
   * used to pass for D1) the connection's single database. Anything else is an error: a write must
   * never land in a database the caller did not name.
   */
  private async resolveTarget(database?: string): Promise<D1Target> {
    const name = database?.trim() ?? '';
    if (!name) {
      if (this.databases.size === 0) await this.refreshDatabases();
      const only = this.databases.size === 1 ? [...this.databases.values()][0] : undefined;
      if (only) return only;
      if (this.databases.size === 0) throw new Error('This connection has no D1 databases.');
      throw new Error('Choose a database: this connection reaches more than one.');
    }

    const known = this.findTarget(name);
    if (known) return known;

    const retryAfter = this.unknownUntil.get(name) ?? 0;
    if (!this.pinnedDatabaseId && Date.now() >= retryAfter) {
      await this.refreshDatabases();
      const refreshed = this.findTarget(name);
      if (refreshed) return refreshed;
      this.unknownUntil.set(name, Date.now() + UNKNOWN_NAME_TTL_MS);
    }

    if (name === 'main' && this.databases.size === 1) return [...this.databases.values()][0];
    throw new Error(`The D1 database "${name}" was not found for this connection.`);
  }

  /** The target for `database` when it is already known, without any request. */
  private resolveCached(database?: string): D1Target | undefined {
    const name = database?.trim() ?? '';
    const only = this.databases.size === 1 ? [...this.databases.values()][0] : undefined;
    if (!name) return only;
    // The explorer used to pass 'main' for D1 (SQLite's fixed schema name). With one database that is
    // unambiguous, so it needs no listing; a database really named 'main' still wins.
    return this.findTarget(name) ?? (name === 'main' ? only : undefined);
  }

  private findTarget(name: string): D1Target | undefined {
    const exact = this.databases.get(name);
    if (exact) return exact;
    const bare = [...this.databases.values()].filter(t => t.name === name);
    return bare.length === 1 ? bare[0] : undefined;
  }

  // ── Transactions ──────────────────────────

  /**
   * Buffers one write for `commit()`. A transaction is one script sent to one database, so it binds to
   * the database it was begun with, or to the first write's when it was begun without one.
   */
  bufferWrite(database: string | undefined, sql: string, params: unknown[]): void {
    this.bindTransaction(database);
    this.txBuffer.push(bindStatement(sql, params));
  }

  /** Binds the open transaction to `database`, or checks a later write names the same one. */
  bindTransaction(database: string | undefined): void {
    const name = database?.trim();
    if (!name) return;
    // Compared by target, not by spelling: `orders` and `orders (Acme)` can be the same database.
    const target = this.resolveCached(name);
    const key = target ? `${target.accountId}/${target.id}` : name;
    if (this.txKey && this.txKey !== key) {
      throw new Error(
        `A D1 transaction covers one database; it was begun on "${this.txDatabase}", not "${name}".`
      );
    }
    this.txKey = key;
    this.txDatabase = name;
  }

  // ── Dialect Helpers ───────────────────────

  quoteIdentifier(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
  }

  getTypeKeywords(): string[] {
    return [
      // SQLite type affinities (D1 is SQLite under the hood)
      'TEXT',
      'INTEGER',
      'REAL',
      'BLOB',
      'NUMERIC',
      'INT',
      'TINYINT',
      'SMALLINT',
      'MEDIUMINT',
      'BIGINT',
      'INT2',
      'INT8',
      'CHARACTER',
      'VARCHAR',
      'NCHAR',
      'NVARCHAR',
      'CLOB',
      'DOUBLE',
      'FLOAT',
      'DECIMAL',
      'BOOLEAN',
      'DATE',
      'DATETIME',
      'TIMESTAMP'
    ];
  }

  // ── Internal: HTTP transport ──────────────

  /** Runs one statement of the catalogue reads, whose rows come as objects. */
  async execute(
    database: string | undefined,
    sql: string,
    params: unknown[] = [],
    controller?: AbortController
  ): Promise<D1QueryResult[]> {
    const statement = params.length > 0 ? bindStatement(sql, params) : { sql };
    return (await this.post(database, 'query', statement, controller)) as D1QueryResult[];
  }

  /** Runs one statement and gives its rows as lists, beside the names of the columns. */
  async executeRaw(
    database: string | undefined,
    statement: D1Statement,
    controller?: AbortController
  ): Promise<D1RawResult> {
    const [result] = (await this.post(database, 'raw', statement, controller)) as D1RawResult[];
    return result;
  }

  /**
   * Runs the statements of one change. They go in one request, which D1 saves whole or not at all, so a change that does not
   * fit is refused here and never sent in parts.
   */
  async executeAtomically(
    database: string | undefined,
    statements: readonly D1Statement[]
  ): Promise<D1QueryResult[]> {
    assertFits(statements);
    return (await this.post(database, 'query', { batch: statements })) as D1QueryResult[];
  }

  private async post(
    database: string | undefined,
    endpoint: 'query' | 'raw',
    body: D1Statement | { batch: readonly D1Statement[] },
    controller?: AbortController
  ): Promise<unknown> {
    // The controller is tracked from the first moment, so `terminate()` and `cancelQuery()` reach a
    // statement that is still working out which database it is for. A known database is resolved
    // without yielding, so the request leaves as early as it always did.
    const abortable = controller ?? new AbortController();
    if (abortable.signal.aborted) {
      const cancelErr: D1AdapterError = new Error('Query was cancelled.');
      cancelErr.code = 'ECANCEL';
      throw cancelErr;
    }
    this.inFlightControllers.add(abortable);
    try {
      const target = this.resolveCached(database) ?? (await this.resolveTarget(database));
      const res = await this.cloudflareFetch(
        `/accounts/${encode(target.accountId)}/d1/database/${encode(target.id)}/${endpoint}`,
        { method: 'POST', body: JSON.stringify(body) },
        abortable
      );
      return res.result;
    } finally {
      this.inFlightControllers.delete(abortable);
    }
  }

  /** Every page of a list endpoint. Stops on `result_info.total_pages`, or on a short page without it. */
  private async fetchAllPages<T>(path: string, perPage: number): Promise<T[]> {
    const items: T[] = [];
    const joiner = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.cloudflareFetch(`${path}${joiner}page=${page}&per_page=${perPage}`, {
        method: 'GET'
      });
      const batch = Array.isArray(res.result) ? (res.result as T[]) : [];
      items.push(...batch);
      const totalPages = res.result_info?.total_pages;
      if (totalPages !== undefined ? page >= totalPages : batch.length < perPage) break;
    }
    return items;
  }

  private async cloudflareFetch(
    path: string,
    init: { method: string; body?: string },
    customController?: AbortController
  ): Promise<D1ApiResponse<unknown>> {
    if (!this.apiToken) throw new Error('D1: not connected. Call connect() first.');

    const controller = customController ?? new AbortController();
    if (controller.signal.aborted) {
      const cancelErr: D1AdapterError = new Error('Query was cancelled.');
      cancelErr.code = 'ECANCEL';
      throw cancelErr;
    }

    this.inFlightControllers.add(controller);
    try {
      let response: Response;
      try {
        response = await fetch(`${cloudflareApiBase()}${path}`, {
          method: init.method,
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json'
          },
          body: init.body,
          signal: controller.signal
        });
      } catch (err) {
        if ((err as Error).name === 'AbortError' || controller.signal.aborted) {
          const cancelErr: D1AdapterError = new Error('Query was cancelled.');
          cancelErr.code = 'ECANCEL';
          cancelErr.cause = err;
          throw cancelErr;
        }
        throw new Error(`Failed to reach Cloudflare API: ${errorMessage(err)}`);
      }

      let json: D1ApiResponse<unknown>;
      try {
        json = (await response.json()) as D1ApiResponse<unknown>;
      } catch {
        throw httpError(
          `Cloudflare API returned an unreadable response (HTTP ${response.status}).`,
          response.status
        );
      }

      if (!response.ok || !json.success) {
        throw httpError(apiErrorMessage(json.errors, response.status), response.status);
      }

      return json;
    } finally {
      this.inFlightControllers.delete(controller);
    }
  }
}
