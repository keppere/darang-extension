// ──────────────────────────────────────────────
// redisGuard.ts — Single worker-side D5 guard for all Redis execution paths.
//
// Enforces both read-only mode (`REDIS_READ_ONLY`) and dangerous-command
// confirmations (`ECONFIRM`) across console runs (including MULTI blocks),
// future write dialect ops (R4 key editing, R7 PUBLISH, R8 stream XACK/XCLAIM/XTRIM),
// and AI assistant paths.
// ──────────────────────────────────────────────

import {
  TRANSACTION_FRAME_COMMANDS,
  canonicalRedisCommandKey,
  getRedisConfirmationReason,
  isRedisCommandReadOnly,
  redisError,
  requiresRedisConfirmation,
  type RedisCommandFlags
} from '@ext/dialect-redis/shared';

export interface RedisGuardOptions {
  /** True when either the connection's `redisOptions.readOnly` or the request's `opts.readOnly` is set. */
  readOnly: boolean;
  /** True when confirm-list commands require confirmation (connection's `confirmDangerous !== false`). */
  confirmDangerous: boolean;
  /** True when the user explicitly confirmed this run. */
  confirmed?: boolean;
  /** Optional `COMMAND INFO` flags fetched from the server; falls back to the static catalog when absent. */
  commandInfo?: ReadonlyMap<string, RedisCommandFlags>;
}

/**
 * Enforces D5 read-only and dangerous-command confirmation rules for a batch of parsed Redis commands.
 * Throws `REDIS_READ_ONLY` for any write/unknown command when `readOnly` is true, and
 * `ECONFIRM` for any confirm-list command when `confirmDangerous` is true and `confirmed !== true`.
 */
export function guardRedisCommands(
  commands: ReadonlyArray<readonly string[]>,
  options: RedisGuardOptions
): void {
  const { readOnly, confirmDangerous, confirmed, commandInfo } = options;

  for (const args of commands) {
    if (args.length === 0) continue;
    const head = args[0]?.trim().toUpperCase() ?? '';
    if (!head) continue;
    const display = canonicalRedisCommandKey(args).replace('|', ' ');

    if (readOnly && !TRANSACTION_FRAME_COMMANDS.has(head)) {
      if (!isRedisCommandReadOnly(args, commandInfo)) {
        throw redisError(
          'REDIS_READ_ONLY',
          `Command "${display}" is not allowed on a read-only connection.`
        );
      }
    }

    if (confirmDangerous && confirmed !== true && requiresRedisConfirmation(args)) {
      const reason = getRedisConfirmationReason(args);
      throw redisError('ECONFIRM', `${display} needs confirmation: ${reason}`);
    }
  }
}
