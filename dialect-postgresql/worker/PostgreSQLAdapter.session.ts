// ──────────────────────────────────────────────
// PostgreSQL backup sessions — a consistent read snapshot for the source of a database mirror and a private write
// connection for its destination. Both reserve one connection that nothing else can
// reach: the adapter-wide `activeTransaction` would drag a user's own queries on the same connection into a
// half-applied chunk. A session's connection is destroyed when it ends (never returned to the pool), because the
// settings below would otherwise leak into the next user query that borrows it.
// ──────────────────────────────────────────────

import crypto from 'crypto';
import type { PoolClient } from 'pg';
import type { QueryResult } from '@shared/types/query.types';
import type { ReadSnapshotOptions, WriteSessionOptions } from '@host/worker/dialect';
import { enrichPgError, type BackupSession } from './PostgreSQLAdapter.core';
import type { PostgreSQLAdapter } from './PostgreSQLAdapter';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/worker/log';

const log = rootLog.child('postgresql');

const SESSION_TIMEOUT_MS = 6 * 60 * 60 * 1000; // safety net for a session nobody ended

/**
 * What `col::text` prints depends on these, so both servers of a mirror pin them to the same values. The empty
 * `search_path` makes every deparsed name (`format_type`, `pg_get_expr`, `pg_get_*def`) schema-qualified, so that text
 * replays on a destination whatever its own `search_path` is.
 */
export const PG_EXACT_TEXT_SETTINGS: readonly string[] = [
  `SET search_path = ''`,
  `SET DateStyle = 'ISO, MDY'`,
  `SET IntervalStyle = 'postgres'`,
  `SET TimeZone = 'UTC'`,
  `SET extra_float_digits = 3`,
  `SET bytea_output = 'hex'`,
  `SET lc_monetary = 'C'`,
  `SET standard_conforming_strings = on`,
  `SET client_encoding = 'UTF8'`,
  // The engine does destination work between two source queries; a server-side idle limit must not end the snapshot.
  `SET idle_in_transaction_session_timeout = 0`
];

/** Every value comes back as the exact text the server sent: the mirror never lets a driver interpret a value. */
const RAW_TEXT_TYPES = { getTypeParser: () => (value: string) => value };

export interface PostgreSQLAdapterSessionMixin {
  beginReadSnapshot(
    this: PostgreSQLAdapter,
    database: string,
    options?: ReadSnapshotOptions
  ): Promise<{
    snapshotId: string;
    warnings: string[];
    nonSnapshotTables: { name: string; engine: string }[];
  }>;
  querySnapshot<T = Record<string, unknown>>(
    this: PostgreSQLAdapter,
    snapshotId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  endReadSnapshot(this: PostgreSQLAdapter, snapshotId: string): Promise<void>;
  beginWriteSession(
    this: PostgreSQLAdapter,
    database: string,
    options?: WriteSessionOptions
  ): Promise<{ sessionId: string }>;
  queryWriteSession<T = Record<string, unknown>>(
    this: PostgreSQLAdapter,
    sessionId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
  endWriteSession(this: PostgreSQLAdapter, sessionId: string): Promise<void>;
  cancelSessionQuery(this: PostgreSQLAdapter, sessionId: string): Promise<void>;
}

async function reserveClient(adapter: PostgreSQLAdapter, database: string): Promise<PoolClient> {
  adapter.ensurePool();
  // A database created a moment ago (by the mirror itself) is not in the pool router yet.
  if (!adapter.physicalDatabases.has(database)) {
    for (const name of await adapter.getDatabases()) adapter.physicalDatabases.add(name);
  }
  if (!adapter.physicalDatabases.has(database)) {
    throw new Error(`The database "${database}" does not exist on this server.`);
  }
  return adapter.getPoolForDatabase(database).connect();
}

async function run<T>(
  client: PoolClient,
  sql: string,
  params: unknown[] | undefined
): Promise<QueryResult<T>> {
  const started = Date.now();
  try {
    const res = await client.query({
      text: sql,
      values: params && params.length > 0 ? params : undefined,
      types: RAW_TEXT_TYPES
    });
    // A multi-statement string answers with an array of results; the mirror only ever sends one statement.
    const last = Array.isArray(res) ? res[res.length - 1] : res;
    return {
      rows: (last?.rows ?? []) as T[],
      fields: [],
      affectedRows: last?.rowCount ?? undefined,
      rowCount: last?.rowCount ?? undefined,
      executionTimeMs: Date.now() - started,
      sql
    };
  } catch (err) {
    throw enrichPgError(err);
  }
}

/** One statement at a time per connection: the engine may ask for several at once (a listing is a dozen catalog reads). */
function enqueue<T>(
  session: BackupSession,
  sql: string,
  params: unknown[] | undefined
): Promise<QueryResult<T>> {
  const result = session.tail.then(() => run<T>(session.client, sql, params));
  session.tail = bestEffort(result, 'queued session statement', log);
  return result;
}

function destroy(client: PoolClient): void {
  // `true` destroys the connection instead of returning it to the pool.
  client.release(true);
}

export const postgresqlAdapterSessionMixin: PostgreSQLAdapterSessionMixin = {
  async beginReadSnapshot(
    this: PostgreSQLAdapter,
    database: string,
    options: ReadSnapshotOptions = {}
  ) {
    const client = await reserveClient(this, database);
    // Registered BEFORE the setup queries run, so a disconnect() that arrives while they are awaited finds the session.
    const snapshotId = crypto.randomUUID();
    const timer = setTimeout(() => {
      void bestEffort(this.endReadSnapshot(snapshotId), 'end expired read snapshot', log);
    }, SESSION_TIMEOUT_MS);
    timer.unref();
    this.snapshotSessions.set(snapshotId, { client, timer, tail: Promise.resolve() });
    try {
      for (const setting of PG_EXACT_TEXT_SETTINGS) await client.query(setting);
      if (options.lockWaitTimeoutSec !== undefined) {
        // A read of a table queues behind an ALTER TABLE that waits for someone else's transaction (55P03 when it gives up).
        const seconds = Math.max(1, Math.floor(Number(options.lockWaitTimeoutSec)) || 1);
        await client.query(`SET lock_timeout = ${seconds * 1000}`);
      }
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // The first statement of a REPEATABLE READ transaction takes the snapshot, not BEGIN.
      await client.query('SELECT 1');
      return { snapshotId, warnings: [], nonSnapshotTables: [] };
    } catch (err) {
      await bestEffort(this.endReadSnapshot(snapshotId), 'end read snapshot', log);
      throw enrichPgError(err);
    }
  },

  async querySnapshot<T = Record<string, unknown>>(
    this: PostgreSQLAdapter,
    snapshotId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    const session = this.snapshotSessions.get(snapshotId);
    if (!session) throw new Error(`Snapshot session "${snapshotId}" not found or has expired.`);
    return enqueue<T>(session, sql, params);
  },

  async endReadSnapshot(this: PostgreSQLAdapter, snapshotId: string): Promise<void> {
    const session = this.snapshotSessions.get(snapshotId);
    if (!session) return;
    this.snapshotSessions.delete(snapshotId);
    clearTimeout(session.timer);
    await bestEffort(session.client.query('ROLLBACK'), 'rollback of ended session', log);
    destroy(session.client);
  },

  async beginWriteSession(
    this: PostgreSQLAdapter,
    database: string,
    options: WriteSessionOptions = {}
  ): Promise<{ sessionId: string }> {
    const client = await reserveClient(this, database);
    const sessionId = crypto.randomUUID();
    const timer = setTimeout(() => {
      void bestEffort(this.endWriteSession(sessionId), 'end expired write session', log);
    }, SESSION_TIMEOUT_MS);
    timer.unref();
    this.writeSessions.set(sessionId, { client, timer, tail: Promise.resolve() });
    try {
      // A fixed allow-list: nothing but these statements is ever built, and every value is a literal of this file.
      if (options.exactText)
        for (const setting of PG_EXACT_TEXT_SETTINGS) await client.query(setting);
      if (options.checkFunctionBodies !== undefined) {
        await client.query(
          `SET check_function_bodies = ${options.checkFunctionBodies ? 'on' : 'off'}`
        );
      }
      if (options.lockWaitTimeoutSec !== undefined) {
        const seconds = Math.max(1, Math.floor(Number(options.lockWaitTimeoutSec)) || 1);
        await client.query(`SET lock_timeout = ${seconds * 1000}`);
      }
      if (options.replicationRoleReplica) {
        try {
          await client.query('SET session_replication_role = replica');
        } catch (err) {
          if ((err as { code?: string }).code === '42501') {
            throw new Error(
              'This account is not allowed to set session_replication_role, which a mirror needs so that its own ' +
                'writes do not fire foreign keys or triggers. Use a superuser (or rds_superuser) for the destination, ' +
                'or on PostgreSQL 15+ run: GRANT SET ON PARAMETER session_replication_role TO <the account>.'
            );
          }
          throw err;
        }
      }
      return { sessionId };
    } catch (err) {
      await bestEffort(this.endWriteSession(sessionId), 'end write session', log);
      throw enrichPgError(err);
    }
  },

  /** Runs `sql` as given: it is program-built DDL or DML whose text may hold anything. */
  async queryWriteSession<T = Record<string, unknown>>(
    this: PostgreSQLAdapter,
    sessionId: string,
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    const session = this.writeSessions.get(sessionId);
    if (!session) throw new Error(`Write session "${sessionId}" not found or has expired.`);
    return enqueue<T>(session, sql, params);
  },

  async endWriteSession(this: PostgreSQLAdapter, sessionId: string): Promise<void> {
    const session = this.writeSessions.get(sessionId);
    if (!session) return;
    this.writeSessions.delete(sessionId);
    clearTimeout(session.timer);
    // Anything still open is the abandoned half of a chunk.
    await bestEffort(session.client.query('ROLLBACK'), 'rollback of ended session', log);
    destroy(session.client);
  },

  async cancelSessionQuery(this: PostgreSQLAdapter, sessionId: string): Promise<void> {
    const session = this.snapshotSessions.get(sessionId) ?? this.writeSessions.get(sessionId);
    if (!session) return;
    const pid = (session.client as unknown as { processID?: number }).processID;
    if (typeof pid !== 'number') return;
    try {
      const pool = this.getPoolForDatabase();
      await pool.query('SELECT pg_cancel_backend($1)', [pid]);
    } catch {
      // Ignore errors.
    }
  }
};
