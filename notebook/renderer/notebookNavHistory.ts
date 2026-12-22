export interface NotebookNavEntry {
  readonly docId: string;
  readonly viaParentDocId?: string;
}

export interface NotebookTabHistory {
  readonly entries: readonly NotebookNavEntry[];
  readonly index: number;
}

export interface NotebookNavTarget {
  readonly index: number;
  readonly entry: NotebookNavEntry;
}

export const MAX_NOTEBOOK_NAV_HISTORY = 100;

/**
 * Record an in-tab navigation from `fromEntry` to `toEntry`, truncating any forward branch
 * past `current.index` and capping total entries to `maxEntries`.
 */
export function pushNavHistory(
  current: NotebookTabHistory | undefined,
  fromEntry: NotebookNavEntry,
  toEntry: NotebookNavEntry,
  maxEntries = MAX_NOTEBOOK_NAV_HISTORY
): NotebookTabHistory {
  if (fromEntry.docId === toEntry.docId) {
    return current ?? { entries: [fromEntry], index: 0 };
  }

  let prefix: NotebookNavEntry[];
  if (!current || current.entries.length === 0) {
    prefix = [fromEntry];
  } else {
    const safeIndex = Math.max(0, Math.min(current.index, current.entries.length - 1));
    prefix = current.entries.slice(0, safeIndex + 1);
    const last = prefix[prefix.length - 1];
    if (last?.docId !== fromEntry.docId) {
      prefix.push(fromEntry);
    } else if (fromEntry.viaParentDocId !== undefined && last.viaParentDocId === undefined) {
      prefix[prefix.length - 1] = fromEntry;
    }
  }

  const combined = [...prefix, toEntry];
  const limit = Math.max(2, maxEntries);
  const entries = combined.length > limit ? combined.slice(combined.length - limit) : combined;
  return {
    entries,
    index: entries.length - 1
  };
}

/** Find the nearest backward history entry that satisfies `isAvailable`, or `null` if none. */
export function findBackTarget(
  history: NotebookTabHistory | undefined,
  isAvailable: (docId: string) => boolean = () => true
): NotebookNavTarget | null {
  if (!history || history.entries.length === 0 || history.index <= 0) return null;
  const start = Math.min(history.index - 1, history.entries.length - 1);
  for (let i = start; i >= 0; i -= 1) {
    const entry = history.entries[i];
    if (entry && isAvailable(entry.docId)) {
      return { index: i, entry };
    }
  }
  return null;
}

/** Find the nearest forward history entry that satisfies `isAvailable`, or `null` if none. */
export function findForwardTarget(
  history: NotebookTabHistory | undefined,
  isAvailable: (docId: string) => boolean = () => true
): NotebookNavTarget | null {
  if (!history || history.entries.length === 0) return null;
  const start = Math.max(0, history.index) + 1;
  for (let i = start; i < history.entries.length; i += 1) {
    const entry = history.entries[i];
    if (entry && isAvailable(entry.docId)) {
      return { index: i, entry };
    }
  }
  return null;
}

/** Return a copy of `history` moved to `targetIndex` (clamped within bounds). */
export function moveNavHistoryToIndex(
  history: NotebookTabHistory,
  targetIndex: number
): NotebookTabHistory {
  if (history.entries.length === 0) {
    return { entries: [], index: 0 };
  }
  const clamped = Math.max(0, Math.min(targetIndex, history.entries.length - 1));
  return {
    entries: history.entries,
    index: clamped
  };
}

/** Whether backward navigation is currently available. */
export function canGoBack(
  history: NotebookTabHistory | undefined,
  isAvailable?: (docId: string) => boolean
): boolean {
  return findBackTarget(history, isAvailable) !== null;
}

/** Whether forward navigation is currently available. */
export function canGoForward(
  history: NotebookTabHistory | undefined,
  isAvailable?: (docId: string) => boolean
): boolean {
  return findForwardTarget(history, isAvailable) !== null;
}
