// ──────────────────────────────────────────────
// redisConfirm.ts — Destructive confirmation dialog copy for Redis console commands.
// ──────────────────────────────────────────────

import type { ConnectionConfig } from '@shared/types/connection.types';
import type { QueryModeDestructiveConfirmText } from '@host/renderer/dialects';
import {
  assessRedisRisk,
  getRedisConfirmationReason,
  redisConfirmDangerous
} from '@ext/dialect-redis/shared';

/**
 * Returns confirmation dialog copy when a Redis console command is on D5's curated
 * confirmation list and the connection's `confirmDangerous` switch is on (default),
 * or `null` when it can run without confirmation.
 */
export function confirmRedisCommand(
  query: string,
  config?: ConnectionConfig
): QueryModeDestructiveConfirmText | null {
  if (!redisConfirmDangerous(config)) return null;

  const verdict = assessRedisRisk(query);
  if (verdict.risk !== 'destructive') return null;

  const command = verdict.command ?? 'this command';
  const body = getRedisConfirmationReason(command);

  return {
    title: `Run ${command}?`,
    productionTitle: `Destructive Redis Command on Production`,
    scope: `You are about to run ${command}.`,
    body,
    changesNothing: command === 'KEYS'
  };
}
