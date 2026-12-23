// ──────────────────────────────────────────────
// RedisAdapter.info.ts — Internal telemetry command routing on the metadata client.
//
// Logging rule: log ONLY command names and connection ids. Never arguments or replies.
// ──────────────────────────────────────────────

import type { TypeMapping } from 'redis';
import type { QueryResult } from '@shared/types/query.types';
import { errorCode } from '@shared/utils/errors';
import { log as rootLog } from '@host/worker/log';
import {
  canonicalRedisCommandKey,
  mapRedisReply,
  normalizeRedisError,
  redisError,
  type ParsedRedisCommand
} from '@ext/dialect-redis/shared';
import type { RedisAdapterCore } from './RedisAdapter.core';
import { isRefusal } from './redisCommand';

const log = rootLog.child('redis-telemetry');

/** Single read-only telemetry commands routed to the database's metadata client (D3a). */
export const TELEMETRY_READ_COMMANDS: ReadonlySet<string> = new Set([
  'INFO',
  'CLIENT|LIST',
  'SLOWLOG|GET',
  'LATENCY|LATEST',
  'MEMORY|STATS'
]);

export interface RunTelemetryCommandOptions {
  readonly connectionId?: string;
  readonly respVersion: 2 | 3;
  readonly sql: string;
  readonly startedAt: number;
  readonly maxRows?: number;
  readonly typeMapping: TypeMapping;
}

/** True when a parsed document is exactly one read-only telemetry command. */
export function isTelemetryReadCommand(commands: readonly ParsedRedisCommand[]): boolean {
  if (commands.length !== 1) return false;
  return TELEMETRY_READ_COMMANDS.has(canonicalRedisCommandKey(commands[0].args));
}

function toBufferArgs(cmd: ParsedRedisCommand): Buffer[] {
  return cmd.argBytes.map(bytes => Buffer.from(bytes));
}

/**
 * Runs a single telemetry read command on `getMetadataClient(targetDb)` and maps the reply with
 * the console's own `mapRedisReply` and `typeMapping` so internal and console rows match.
 */
export async function runTelemetryCommand(
  adapter: RedisAdapterCore,
  cmd: ParsedRedisCommand,
  targetDb: number,
  options: RunTelemetryCommandOptions
): Promise<QueryResult> {
  const key = canonicalRedisCommandKey(cmd.args);
  const display = key.replace('|', ' ');

  log.debug('Executing Redis telemetry command', {
    connectionId: options.connectionId,
    command: key
  });

  const meta = await adapter.getMetadataClient(targetDb);
  let reply: unknown;
  try {
    reply = await meta.sendCommand(toBufferArgs(cmd), { typeMapping: options.typeMapping });
  } catch (err) {
    const normalized = normalizeRedisError(err);
    if (isRefusal(normalized)) {
      const code = errorCode(normalized) ?? 'NOPERM';
      throw redisError(
        code,
        `Cannot run ${display}: the connection's ACL user is not allowed to run this command.`
      );
    }
    throw normalized;
  }

  return mapRedisReply(reply, cmd.args, {
    respVersion: options.respVersion,
    sql: options.sql,
    executionTimeMs: Date.now() - options.startedAt,
    maxRows: options.maxRows
  });
}
