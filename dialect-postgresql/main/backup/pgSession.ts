// The destination write session of a PostgreSQL mirror.

import type { WriteSessionOptions } from '@host/main/backup';

export const TARGET_SESSION_PG = {
  // Foreign keys and the destination's own triggers must not fire for the mirror's writes.
  replicationRoleReplica: true,
  // A function may be created before the tables its body names.
  checkFunctionBodies: false,
  // The same output settings the source runs with, and an empty search_path (every name arrives schema-qualified).
  exactText: true,
  // A DDL that waits on someone's open transaction fails that object instead of hanging the run.
  lockWaitTimeoutSec: 60
} as const satisfies WriteSessionOptions;
