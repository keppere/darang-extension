// ──────────────────────────────────────────────
// RedisAdapter.query.ts — Redis command console execution, worker-side guard,
// unbounded read pre-flight, MULTI/EXEC blocks, cancel and COMMAND DOCS.
//
// Logging rule: log ONLY command names and connection ids. Never key names,
// values, arguments or passwords.
// ──────────────────────────────────────────────

import { RESP_TYPES, type TypeMapping } from 'redis';
import type { FieldInfo, QueryResult } from '@shared/types/query.types';
import type { QueryMode } from '@host/shared/dialects/queryExecution';
import type { QueryExecOptions } from '@host/worker/dialect';
import { bestEffort, yieldToEventLoop } from '@shared/utils/async';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';
import {
  REDIS_READ_ONLY_ALLOWLIST,
  STATIC_REDIS_COMMAND_FLAGS,
  canonicalRedisCommandKey,
  extractRedisSecrets,
  formatRedisScalar,
  getConsoleDisallowedReason,
  isRedisReadOnly,
  mapRedisReply,
  normalizeRedisError,
  parseCommandDocsReply,
  parseCommandInfoReply,
  parseRedisDbIndex,
  redactRedisCommandText,
  redactSecretsFromMessage,
  redisConfirmDangerous,
  redisError,
  tokenizeRedisDocument,
  type ParsedRedisCommand,
  type RedisCommandDoc,
  type RedisCommandFlags
} from '@ext/dialect-redis/shared';
import type { ActiveConsoleQuery, ManagedRedisClient, RedisAdapterCore } from './RedisAdapter.core';
import { isRefusal, sendOptional } from './redisCommand';
import { RedisClusterClient } from './redisCluster';
import { guardRedisCommands } from './redisGuard';
import { isTelemetryReadCommand, runTelemetryCommand } from './RedisAdapter.info';

const log = rootLog.child('redis-console');

const STREAM_BATCH_SIZE = 1_000;

/**
 * Type mapping for console `sendCommand`:
 * - BLOB_STRING / VERBATIM_STRING -> Buffer (binary-safe)
 * - NUMBER / BIG_NUMBER / DOUBLE -> String (exact 64-bit ints & inf/nan)
 * - MAP -> Map (distinguished from Array under RESP3)
 * - SET -> Set
 */
export const CONSOLE_TYPE_MAPPING: TypeMapping = {
  [RESP_TYPES.BLOB_STRING]: Buffer,
  [RESP_TYPES.VERBATIM_STRING]: Buffer,
  [RESP_TYPES.NUMBER]: String,
  [RESP_TYPES.BIG_NUMBER]: String,
  [RESP_TYPES.DOUBLE]: String,
  [RESP_TYPES.MAP]: Map,
  [RESP_TYPES.SET]: Set
};

const SCRIPT_EVAL_COMMANDS = new Set(['EVAL', 'EVALSHA', 'EVAL_RO', 'EVALSHA_RO']);
const SCRIPT_FCALL_COMMANDS = new Set(['FCALL', 'FCALL_RO']);

export interface RedisAdapterQueryMixin {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    mode?: QueryMode,
    targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>>;
  cancelQuery(queryId: string): Promise<boolean>;
  terminate(): Promise<void>;
  commandDocs(signal: AbortSignal): Promise<RedisCommandDoc[]>;
}

function toBufferArgs(cmd: ParsedRedisCommand): Buffer[] {
  return cmd.argBytes.map(bytes => Buffer.from(bytes));
}

function isBusyError(err: unknown): boolean {
  const code = errorCode(err);
  if (code === 'BUSY') return true;
  return /\bBUSY\b/i.test(errorMessage(err));
}

function isNotBusyError(err: unknown): boolean {
  const code = errorCode(err);
  if (code === 'NOTBUSY') return true;
  return /\bNOTBUSY\b/i.test(errorMessage(err));
}

function parseIntArg(raw: string | undefined): number | null {
  if (raw === undefined || !/^-?\d+$/.test(raw.trim())) return null;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(n) ? n : null;
}

function computeRangeCount(total: number, startArg: number, stopArg: number): number {
  if (total <= 0) return 0;
  let start = startArg < 0 ? total + startArg : startArg;
  let stop = stopArg < 0 ? total + stopArg : stopArg;
  if (start < 0) start = 0;
  if (stop >= total) stop = total - 1;
  if (start > stop || start >= total) return 0;
  return stop - start + 1;
}

function parseCountReply(reply: unknown): number | null {
  if (reply === null || reply === undefined) return null;
  const text = formatRedisScalar(reply).trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function formatErrorWithRedaction(err: unknown, secrets: readonly string[]): Error {
  const normalized = normalizeRedisError(err);
  const safeMessage = redactSecretsFromMessage(normalized.message, secrets);
  if (safeMessage === normalized.message) return normalized;
  const redacted = new Error(safeMessage);
  const code = errorCode(normalized);
  if (code !== undefined) (redacted as { code?: unknown }).code = code;
  return redacted;
}

async function ensureCommandInfoLoaded(
  adapter: RedisAdapterCore,
  commands: readonly ParsedRedisCommand[]
): Promise<Map<string, RedisCommandFlags>> {
  const resolved = new Map<string, RedisCommandFlags>();
  const toFetch = new Set<string>();

  for (const cmd of commands) {
    const key = canonicalRedisCommandKey(cmd.args);
    if (!key) continue;
    if (REDIS_READ_ONLY_ALLOWLIST.has(key)) continue;

    if (adapter.commandInfoCache.has(key)) {
      const cached = adapter.commandInfoCache.get(key);
      if (cached) resolved.set(key, cached);
      continue;
    }

    const head = cmd.args[0]?.trim().toUpperCase();
    if (head && !adapter.commandInfoCache.has(head)) {
      toFetch.add(head);
    } else {
      const staticEntry = STATIC_REDIS_COMMAND_FLAGS.get(key);
      if (staticEntry) resolved.set(key, staticEntry);
    }
  }

  if (toFetch.size > 0) {
    // On a metadata error the static catalog decides.
    const reply = await bestEffort(
      async () => {
        const meta = await adapter.getMetadataClient(adapter.getPrimaryDb());
        return sendOptional(meta, ['COMMAND', 'INFO', ...toFetch]);
      },
      'read COMMAND INFO for the console guard',
      log
    );
    if (reply !== null && reply !== undefined) {
      for (const [k, info] of parseCommandInfoReply(reply)) {
        adapter.commandInfoCache.set(k, info);
        resolved.set(k, info);
      }
    }
    for (const cmdName of toFetch) {
      if (!adapter.commandInfoCache.has(cmdName)) {
        adapter.commandInfoCache.set(cmdName, null);
      }
    }
  }

  for (const cmd of commands) {
    const key = canonicalRedisCommandKey(cmd.args);
    if (!key || resolved.has(key)) continue;
    const cached = adapter.commandInfoCache.get(key);
    if (cached) {
      resolved.set(key, cached);
    }
  }

  return resolved;
}

async function preflightUnboundedRead(
  adapter: RedisAdapterCore,
  cmd: ParsedRedisCommand,
  database: number
): Promise<void> {
  const threshold = adapter.unboundedReadThreshold;
  const head = cmd.args[0]?.toUpperCase();
  if (!head) return;

  const checkCard = async (probeArgs: ReadonlyArray<string | Buffer>): Promise<number | null> => {
    try {
      const meta = await adapter.getMetadataClient(database);
      const reply = await meta.sendCommand(probeArgs, { typeMapping: CONSOLE_TYPE_MAPPING });
      return parseCountReply(reply);
    } catch (err) {
      // Ignore NOPERM/WRONGTYPE here so the actual command reports the server's real error.
      const normalized = normalizeRedisError(err);
      if (isRefusal(normalized) || errorCode(normalized) === 'WRONGTYPE') return null;
      throw normalized;
    }
  };

  if (head === 'KEYS') {
    const dbsize = await checkCard(['DBSIZE']);
    if (dbsize !== null && dbsize > threshold) {
      throw redisError(
        'REDIS_UNBOUNDED_READ',
        `Refused: KEYS on a database with ${dbsize.toLocaleString()} keys exceeds the console limit (${threshold.toLocaleString()}). Use the key browser (paged SCAN) or run SCAN instead.`
      );
    }
    return;
  }

  if (head === 'HGETALL' && cmd.argBytes[1]) {
    const hlen = await checkCard(['HLEN', Buffer.from(cmd.argBytes[1])]);
    if (hlen !== null && hlen > threshold) {
      throw redisError(
        'REDIS_UNBOUNDED_READ',
        `Refused: HGETALL on a hash with ${hlen.toLocaleString()} fields exceeds the console limit (${threshold.toLocaleString()}). Open the key in the key browser or use HSCAN instead.`
      );
    }
    return;
  }

  if (head === 'SMEMBERS' && cmd.argBytes[1]) {
    const scard = await checkCard(['SCARD', Buffer.from(cmd.argBytes[1])]);
    if (scard !== null && scard > threshold) {
      throw redisError(
        'REDIS_UNBOUNDED_READ',
        `Refused: SMEMBERS on a set with ${scard.toLocaleString()} members exceeds the console limit (${threshold.toLocaleString()}). Open the key in the key browser or use SSCAN instead.`
      );
    }
    return;
  }

  if (head === 'LRANGE' && cmd.argBytes[1]) {
    const start = parseIntArg(cmd.args[2]);
    const stop = parseIntArg(cmd.args[3]);
    if (start === null || stop === null) return;
    // Fast skip for explicitly bounded small positive ranges like LRANGE k 0 99.
    if (start >= 0 && stop >= 0 && stop - start + 1 <= threshold) return;
    const llen = await checkCard(['LLEN', Buffer.from(cmd.argBytes[1])]);
    if (llen !== null) {
      const count = computeRangeCount(llen, start, stop);
      if (count > threshold) {
        throw redisError(
          'REDIS_UNBOUNDED_READ',
          `Refused: LRANGE would return ${count.toLocaleString()} elements, exceeding the console limit (${threshold.toLocaleString()}). Use a smaller range or open the key in the key browser.`
        );
      }
    }
    return;
  }

  if ((head === 'ZRANGE' || head === 'ZREVRANGE') && cmd.argBytes[1]) {
    const upperOpts = cmd.args.slice(4).map(a => a.toUpperCase());
    if (upperOpts.includes('BYSCORE') || upperOpts.includes('BYLEX')) return;
    const limitIdx = upperOpts.indexOf('LIMIT');
    if (limitIdx !== -1) {
      const limitCount = parseIntArg(cmd.args[4 + limitIdx + 2]);
      if (limitCount !== null && limitCount >= 0 && limitCount <= threshold) return;
    }
    const start = parseIntArg(cmd.args[2]);
    const stop = parseIntArg(cmd.args[3]);
    if (start === null || stop === null) return;
    if (start >= 0 && stop >= 0 && stop - start + 1 <= threshold) return;
    const zcard = await checkCard(['ZCARD', Buffer.from(cmd.argBytes[1])]);
    if (zcard !== null) {
      const count = computeRangeCount(zcard, start, stop);
      if (count > threshold) {
        throw redisError(
          'REDIS_UNBOUNDED_READ',
          `Refused: ${head} would return ${count.toLocaleString()} members, exceeding the console limit (${threshold.toLocaleString()}). Use a smaller range, LIMIT, or open the key in the key browser.`
        );
      }
    }
  }
}

async function ensureConsoleClientId(
  adapter: RedisAdapterCore,
  sessionKey: string,
  client: ManagedRedisClient
): Promise<string | null> {
  if (adapter.consoleClientIds.has(sessionKey)) {
    return adapter.consoleClientIds.get(sessionKey) ?? null;
  }
  // A cluster tab talks to several nodes and client ids are per node: an UNBLOCK could reach another client, so
  // cancel reopens the tab's own cluster client instead.
  if (client instanceof RedisClusterClient) {
    adapter.consoleClientIds.set(sessionKey, null);
    return null;
  }
  const reply = await sendOptional(client, ['CLIENT', 'ID']);
  const id = reply === null || reply === undefined ? null : formatRedisScalar(reply).trim() || null;
  adapter.consoleClientIds.set(sessionKey, id);
  return id;
}

async function streamResults<T = Record<string, unknown>>(
  results: QueryResult[],
  onRowBatch?: (rows: T[], set?: number) => void,
  onFields?: (fields: FieldInfo[], set?: number) => void
): Promise<void> {
  if (!onRowBatch && !onFields) return;
  for (let setIdx = 0; setIdx < results.length; setIdx++) {
    const res = results[setIdx];
    if (onFields) onFields(res.fields, setIdx);
    if (onRowBatch && res.rows.length > 0) {
      for (let i = 0; i < res.rows.length; i += STREAM_BATCH_SIZE) {
        onRowBatch(res.rows.slice(i, i + STREAM_BATCH_SIZE) as T[], setIdx);
        if (i + STREAM_BATCH_SIZE < res.rows.length) {
          await yieldToEventLoop();
        }
      }
    }
  }
}

async function cancelActiveConsoleQuery(
  adapter: RedisAdapterCore,
  active: ActiveConsoleQuery
): Promise<void> {
  active.cancelled = true;
  active.abortController.abort();

  const meta = await bestEffort(
    () => adapter.getMetadataClient(active.database),
    'open the Redis metadata client for a console cancel',
    log
  );
  const cmdUpper = active.commandName.toUpperCase();

  if (meta?.isOpen) {
    // 1. Busy Lua script -> SCRIPT KILL
    if (SCRIPT_EVAL_COMMANDS.has(cmdUpper)) {
      try {
        await meta.sendCommand(['SCRIPT', 'KILL']);
        return;
      } catch {
        // UNKILLABLE / NOPERM / NOTBUSY -> fall through to destroy & reopen console client
      }
    }

    // 2. Busy Redis Function -> FUNCTION KILL
    if (SCRIPT_FCALL_COMMANDS.has(cmdUpper)) {
      try {
        await meta.sendCommand(['FUNCTION', 'KILL']);
        return;
      } catch {
        // UNKILLABLE / NOPERM / NOTBUSY -> fall through to destroy & reopen console client
      }
    }

    // 3. Blocked command -> CLIENT UNBLOCK <id> ERROR
    if (active.clientId) {
      try {
        const unblocked = await meta.sendCommand(['CLIENT', 'UNBLOCK', active.clientId, 'ERROR']);
        if (formatRedisScalar(unblocked).trim() === '1') {
          return;
        }
      } catch (err) {
        if (isBusyError(err)) {
          // Server is busy executing a script or function; try SCRIPT KILL then FUNCTION KILL.
          try {
            await meta.sendCommand(['SCRIPT', 'KILL']);
            return;
          } catch (scriptErr) {
            if (isNotBusyError(scriptErr)) {
              try {
                await meta.sendCommand(['FUNCTION', 'KILL']);
                return;
              } catch {
                // Fall through to destroy & reopen console client
              }
            }
          }
        }
        // NOPERM or other refusal -> fall through to destroy & reopen console client
      }
    }
  }

  // 4. Fallback: destroy and reopen ONLY this console client (metadata/browser clients stay open).
  await adapter.destroyAndReopenConsoleClient(active.sessionKey, active.client, active.database);
}

function isMultiBlock(commands: readonly ParsedRedisCommand[]): boolean {
  if (commands.length < 2) return false;
  const first = commands[0].args[0]?.toUpperCase();
  const last = commands[commands.length - 1].args[0]?.toUpperCase();
  return first === 'MULTI' && (last === 'EXEC' || last === 'DISCARD');
}

interface MultiBlockContext {
  readonly adapter: RedisAdapterCore;
  readonly client: ManagedRedisClient;
  readonly active: ActiveConsoleQuery;
  readonly sql: string;
  readonly startedAt: number;
  readonly maxRows?: number;
  readonly checkCancelled: () => void;
}

async function runMultiBlock(
  commands: readonly ParsedRedisCommand[],
  ctx: MultiBlockContext
): Promise<{ mapped: QueryResult; selectedDb: number | undefined }> {
  const { adapter, client, active, sql, startedAt, maxRows, checkCancelled } = ctx;
  const lastCmd = commands[commands.length - 1];
  const isDiscard = lastCmd.args[0]?.toUpperCase() === 'DISCARD';
  let inMulti = false;
  let reply: unknown;
  let selectedDb: number | undefined;

  try {
    checkCancelled();
    await client.sendCommand(toBufferArgs(commands[0]), { typeMapping: CONSOLE_TYPE_MAPPING });
    inMulti = true;
    checkCancelled();

    const innerCommands = commands.slice(1, -1);
    for (const inner of innerCommands) {
      checkCancelled();
      await client.sendCommand(toBufferArgs(inner), { typeMapping: CONSOLE_TYPE_MAPPING });
      checkCancelled();
    }

    reply = await client.sendCommand(toBufferArgs(lastCmd), { typeMapping: CONSOLE_TYPE_MAPPING });
    inMulti = false;
    checkCancelled();

    if (!isDiscard && Array.isArray(reply)) {
      for (let idx = 0; idx < innerCommands.length; idx++) {
        const inner = innerCommands[idx];
        if (inner.args[0]?.toUpperCase() === 'SELECT' && !(reply[idx] instanceof Error)) {
          const parsed = parseIntArg(inner.args[1]);
          if (parsed !== null && parsed >= 0) selectedDb = parsed;
        }
      }
    }
  } catch (err) {
    if (inMulti && client.isOpen && !active.cancelled) {
      await bestEffort(() => client.sendCommand(['DISCARD']), 'discard failed MULTI block', log);
    }
    throw err;
  }

  const sessionDatabase = selectedDb !== undefined ? `db${selectedDb}` : undefined;
  const extraMessages =
    !isDiscard && reply === null
      ? ['Transaction aborted (a WATCHed key was modified).']
      : undefined;
  const mapped = mapRedisReply(reply, lastCmd.args, {
    respVersion: adapter.getRespVersion(),
    sql: redactRedisCommandText(sql),
    executionTimeMs: Date.now() - startedAt,
    maxRows,
    ...(sessionDatabase ? { sessionDatabase } : {}),
    ...(extraMessages ? { messages: extraMessages } : {})
  });
  return { mapped, selectedDb };
}

export const redisAdapterQueryMixin: RedisAdapterQueryMixin & ThisType<RedisAdapterCore> = {
  async query<T = Record<string, unknown>>(
    sql: string,
    _params?: unknown[],
    database?: string,
    onRowBatch?: (rows: T[], set?: number) => void,
    onFields?: (fields: FieldInfo[], set?: number) => void,
    _mode?: QueryMode,
    _targetIndex?: string,
    opts?: QueryExecOptions
  ): Promise<QueryResult<T>> {
    const startedAt = Date.now();
    const secrets = extractRedisSecrets(sql);
    const commands = tokenizeRedisDocument(sql);

    if (commands.length === 0) {
      return {
        rows: [],
        fields: [],
        rowCount: 0,
        executionTimeMs: Date.now() - startedAt,
        sql: ''
      };
    }

    for (const cmd of commands) {
      if (cmd.unterminatedQuote) {
        throw redisError('ERR', 'Unbalanced quotes in Redis command.');
      }
    }

    // Worker-side guard: disallow protocol-corrupting / PubSub commands, then enforce D5 read-only & confirm policy.
    for (const cmd of commands) {
      const disallowed = getConsoleDisallowedReason(cmd.args);
      if (disallowed) {
        throw redisError('REDIS_CONSOLE_REFUSED', disallowed);
      }
    }

    const config = this.config ?? undefined;
    const readOnly = isRedisReadOnly(config) || opts?.readOnly === true;
    const confirmDangerous = redisConfirmDangerous(config);
    const commandInfo = readOnly ? await ensureCommandInfoLoaded(this, commands) : undefined;

    guardRedisCommands(
      commands.map(c => c.args),
      {
        readOnly,
        confirmDangerous,
        confirmed: opts?.confirmed === true,
        commandInfo
      }
    );

    const sessionKey = opts?.sessionKey ?? '__default__';
    const existingDb = this.consoleClientDbs.get(sessionKey);
    const targetDb =
      database !== undefined ? parseRedisDbIndex(database) : (existingDb ?? this.primaryDb);

    // D3a: route single internal/AI telemetry reads to the metadata client so they never share
    // state with the default console client; writes (CLIENT KILL, SLOWLOG RESET) stay below.
    if (opts?.sessionKey === undefined && isTelemetryReadCommand(commands)) {
      const mapped = await runTelemetryCommand(this, commands[0], targetDb, {
        connectionId: this.config?.id,
        respVersion: this.respVersion,
        sql: redactRedisCommandText(commands[0].raw),
        startedAt,
        maxRows: opts?.maxRows,
        typeMapping: CONSOLE_TYPE_MAPPING
      });
      await streamResults([mapped], onRowBatch, onFields);
      return mapped as QueryResult<T>;
    }

    // Log ONLY command name and connection id (never keys, values, args or passwords).
    log.debug('Executing Redis console command', {
      connectionId: this.config?.id,
      command: canonicalRedisCommandKey(commands[0].args)
    });

    const client = await this.getConsoleClient(sessionKey, targetDb);
    let currentDb = this.consoleClientDbs.get(sessionKey) ?? targetDb;

    // Bring an existing console client in sync if the tab switched its database selector.
    if (database !== undefined && currentDb !== targetDb) {
      try {
        await client.sendCommand(['SELECT', String(targetDb)], {
          typeMapping: CONSOLE_TYPE_MAPPING
        });
        currentDb = targetDb;
        this.consoleClientDbs.set(sessionKey, currentDb);
      } catch (err) {
        throw formatErrorWithRedaction(err, secrets);
      }
    }

    const clientId = await ensureConsoleClientId(this, sessionKey, client);
    const entryKey = opts?.queryId ?? `__console_${++this.consoleQuerySeq}`;
    const active: ActiveConsoleQuery = {
      queryId: entryKey,
      sessionKey,
      client,
      clientId,
      database: currentDb,
      commandName: commands[0].args[0]?.toUpperCase() ?? '',
      cancelled: false,
      abortController: new AbortController()
    };
    this.activeConsoleQueries.set(entryKey, active);

    const checkCancelled = (): void => {
      if (active.cancelled) {
        throw redisError('ECANCEL', 'Query execution cancelled.');
      }
    };

    try {
      // Pre-flight unbounded reads before executing (runs on metadata client so MULTI stays clean).
      for (const cmd of commands) {
        checkCancelled();
        await preflightUnboundedRead(this, cmd, currentDb);
      }

      if (isMultiBlock(commands)) {
        const { mapped, selectedDb } = await runMultiBlock(commands, {
          adapter: this,
          client,
          active,
          sql,
          startedAt,
          maxRows: opts?.maxRows,
          checkCancelled
        });
        if (selectedDb !== undefined) {
          currentDb = selectedDb;
          this.consoleClientDbs.set(sessionKey, currentDb);
        }
        await streamResults([mapped], onRowBatch, onFields);
        return mapped as QueryResult<T>;
      }

      const results: QueryResult[] = [];
      for (const cmd of commands) {
        checkCancelled();
        const cmdStart = Date.now();
        const reply = await client.sendCommand(toBufferArgs(cmd), {
          typeMapping: CONSOLE_TYPE_MAPPING
        });
        checkCancelled();

        let sessionDatabase: string | undefined;
        if (cmd.args[0]?.toUpperCase() === 'SELECT') {
          const parsed = parseIntArg(cmd.args[1]);
          if (parsed !== null && parsed >= 0) {
            currentDb = parsed;
            this.consoleClientDbs.set(sessionKey, currentDb);
            sessionDatabase = `db${currentDb}`;
          }
        }

        results.push(
          mapRedisReply(reply, cmd.args, {
            respVersion: this.respVersion,
            sql: redactRedisCommandText(cmd.raw),
            executionTimeMs: Date.now() - cmdStart,
            maxRows: opts?.maxRows,
            ...(sessionDatabase ? { sessionDatabase } : {})
          })
        );
      }

      await streamResults(results, onRowBatch, onFields);
      const [first, ...rest] = results;
      return (rest.length > 0 ? { ...first, additionalResults: rest } : first) as QueryResult<T>;
    } catch (err) {
      if (active.cancelled) {
        throw redisError('ECANCEL', 'Query execution cancelled.');
      }
      throw formatErrorWithRedaction(err, secrets);
    } finally {
      this.activeConsoleQueries.delete(entryKey);
    }
  },

  async cancelQuery(queryId: string): Promise<boolean> {
    const active = this.activeConsoleQueries.get(queryId);
    if (!active) return false;
    await cancelActiveConsoleQuery(this, active);
    return true;
  },

  async terminate(): Promise<void> {
    const running = Array.from(this.activeConsoleQueries.values());
    if (running.length === 0) return;
    await Promise.allSettled(running.map(active => cancelActiveConsoleQuery(this, active)));
  },

  async commandDocs(signal: AbortSignal): Promise<RedisCommandDoc[]> {
    if (this.cachedCommandDocs !== null) {
      return this.cachedCommandDocs;
    }
    signal.throwIfAborted();
    const meta = await this.getMetadataClient(this.primaryDb);
    signal.throwIfAborted();
    try {
      const reply = await meta.sendCommand(['COMMAND', 'DOCS'], {
        typeMapping: CONSOLE_TYPE_MAPPING
      });
      signal.throwIfAborted();
      const parsed = parseCommandDocsReply(reply);
      this.cachedCommandDocs = parsed;
      return parsed;
    } catch (err) {
      const normalized = normalizeRedisError(err);
      if (isRefusal(normalized)) {
        this.cachedCommandDocs = [];
        return [];
      }
      throw normalized;
    }
  }
};
