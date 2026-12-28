import { useCallback, useState } from 'react';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import type { IsOpen } from '@ext/dialect-mongodb/shared/documentRows';

const LARGE_DOCUMENT = 100 * 1024;
const LARGE_LIST = 1024 * 1024;

function sizeOf(document: ShownDocument): number {
  return document.kind === 'document' ? document.byteLength : 0;
}

/**
 * How deep each document starts open: every level, but only the first of a large document, and of those after the first
 * megabyte. What is loaded later does not change the depth of what is there.
 */
export function openDepths(documents: readonly ShownDocument[]): number[] {
  let total = 0;
  return documents.map(document => {
    const size = sizeOf(document);
    if (size > LARGE_DOCUMENT) return 0;
    total += size;
    return total > LARGE_LIST ? 0 : Infinity;
  });
}

/** Which objects and arrays are open: those down to a depth, but for what the user opened or closed. */
export function useOpenNodes(): {
  isOpenTo: (openDepth: number) => IsOpen;
  toggle: (id: string) => void;
} {
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const isOpenTo = useCallback(
    (openDepth: number): IsOpen =>
      (id, depth) =>
        depth <= openDepth !== toggled.has(id),
    [toggled]
  );
  const toggle = useCallback((id: string) => {
    setToggled(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  return { isOpenTo, toggle };
}
