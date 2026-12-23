// The destination write session of a MySQL / MariaDB mirror.

import type { WriteSessionOptions } from '@host/main/backup';

/** The session settings a destination write needs (the same preamble a SQL dump writes). */
export const TARGET_SESSION_MYSQL = {
  sqlMode: 'NO_AUTO_VALUE_ON_ZERO',
  timeZone: '+00:00',
  foreignKeyChecks: false,
  uniqueChecks: true,
  // A DDL that waits on someone's long transaction fails that table instead of hanging the run.
  lockWaitTimeoutSec: 60
} as const satisfies WriteSessionOptions;
