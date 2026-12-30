// Nothing can be asked of D1 in the middle of a change, so a statement that has to find its row is followed by one that fails
// when it did not, and takes the whole request back.

import { errorMessage } from '@shared/utils/errors';

const MARK = 'darang:';

/** Fails with `message` when the statement before it changed no row. SQLite has no RAISE outside a trigger. */
export const requireChange = (message: string): string =>
  `SELECT CASE WHEN changes() > 0 THEN 1 ELSE json_extract('{}', '${MARK}${message.replaceAll("'", "''")}') END`;

/** The message of the guard that failed, out of what SQLite made of it (`bad JSON path: '…'`). Any other error is kept. */
export function withGuardMessage(err: unknown): unknown {
  const [, message] = /'darang:([\s\S]*)'/.exec(errorMessage(err)) ?? [];
  return message ? new Error(message.replaceAll("''", "'"), { cause: err }) : err;
}
