import { useCallback, useState } from 'react';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import type { IsOpen } from '@ext/dialect-mongodb/shared/documentRows';

const LARGE_DOCUMENT = 100 * 1024;
const LARGE_PAGE = 1024 * 1024;

function sizeOf(document: ShownDocument): number {
  return document.kind === 'document' ? document.byteLength : 0;
}

/**
 * How deep each document starts open: every level, but only the first of a large document, and of all of them on a large
 * page. A large document loaded later does not count for the page, so the others stay as they are.
 */
export function openDepths(documents: readonly ShownDocument[]): number[] {
  const small = documents.map(sizeOf).filter(size => size <= LARGE_DOCUMENT);
  const isLargePage = small.reduce((sum, size) => sum + size, 0) > LARGE_PAGE;
  return documents.map(document =>
    isLargePage || sizeOf(document) > LARGE_DOCUMENT ? 0 : Infinity
  );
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
