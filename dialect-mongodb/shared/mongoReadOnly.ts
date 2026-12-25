import type { ReadOnlyGuardVerdict } from '@host/shared/dialects';
import { guardMongoCommand } from './mongoGuard';
import { parseMongoScript } from './mongoScript';

/** Whether every command of a query only reads. Text that cannot be parsed is refused: nobody knows what it does. */
export function checkMongoReadOnlyQuery(query: string): ReadOnlyGuardVerdict {
  const script = parseMongoScript(query);
  if (!script.ok) return { allowed: false, reason: script.error.message };
  for (const { command } of script.statements) {
    const { readOnlyRefusal } = guardMongoCommand(command);
    if (readOnlyRefusal) return { allowed: false, reason: readOnlyRefusal };
  }
  return { allowed: true };
}
