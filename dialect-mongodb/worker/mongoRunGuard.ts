// ──────────────────────────────────────────────
// mongoRunGuard.ts: the worker's own check of parsed statements, whatever the window said about them.
// ──────────────────────────────────────────────

import { guardMongoCommand, mongoError } from '@ext/dialect-mongodb/shared';
import type { MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';

export interface MongoRunPolicy {
  /** The connection is read-only, or this run is. */
  readonly readOnly: boolean;
  /** The connection asks before dangerous commands. */
  readonly asksFirst: boolean;
  readonly confirmed: boolean;
  /** Where the commands run, for the question. */
  readonly database?: string;
}

/** Throws before anything runs, so a refused statement never leaves the ones before it half done. */
export function assertMongoRunAllowed(
  commands: readonly MongoCommand[],
  { readOnly, asksFirst, confirmed, database }: MongoRunPolicy
): void {
  const verdicts = commands.map(command => guardMongoCommand(command, database));
  const refused = verdicts.find(verdict => verdict.refusal)?.refusal;
  if (refused) throw mongoError('MONGO_REFUSED', refused);
  const refusal = readOnly && verdicts.find(verdict => verdict.readOnlyRefusal)?.readOnlyRefusal;
  if (refusal) throw mongoError('MONGO_READ_ONLY', refusal);
  if (!asksFirst || confirmed) return;
  const reasons = new Set(verdicts.flatMap(verdict => verdict.confirm));
  if (reasons.size > 0) throw mongoError('ECONFIRM', [...reasons].join(' '));
}
