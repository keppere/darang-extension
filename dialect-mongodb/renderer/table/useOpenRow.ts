import { useState } from 'react';

/** The row whose details are open. It closes by itself when the row is gone. */
export function useOpenRow<T>(rows: readonly T[], rowId: (row: T) => string) {
  const [openId, setOpenId] = useState<string>();
  const row =
    openId === undefined ? undefined : rows.find(candidate => rowId(candidate) === openId);
  return {
    row,
    open: (next: T) => setOpenId(rowId(next)),
    /** Going to another row takes the open drawer along. */
    select: (next: T) => {
      if (row) setOpenId(rowId(next));
    },
    close: () => setOpenId(undefined)
  };
}
