import { describe, expect, it } from 'vitest';
import {
  canGoBack,
  canGoForward,
  findBackTarget,
  findForwardTarget,
  moveNavHistoryToIndex,
  pushNavHistory
} from './notebookNavHistory';

describe('notebookNavHistory', () => {
  it('initializes history on first navigation and tracks back/forward', () => {
    const h1 = pushNavHistory(undefined, { docId: 'a' }, { docId: 'b', viaParentDocId: 'a' });
    expect(h1).toEqual({
      entries: [{ docId: 'a' }, { docId: 'b', viaParentDocId: 'a' }],
      index: 1
    });
    expect(canGoBack(h1)).toBe(true);
    expect(canGoForward(h1)).toBe(false);

    const back = findBackTarget(h1);
    expect(back).toEqual({ index: 0, entry: { docId: 'a' } });

    const h2 = moveNavHistoryToIndex(h1, back!.index);
    expect(h2.index).toBe(0);
    expect(canGoBack(h2)).toBe(false);
    expect(canGoForward(h2)).toBe(true);

    const fwd = findForwardTarget(h2);
    expect(fwd).toEqual({ index: 1, entry: { docId: 'b', viaParentDocId: 'a' } });
  });

  it('truncates forward history when navigating to a new page after going back', () => {
    const h1 = pushNavHistory(undefined, { docId: 'a' }, { docId: 'b', viaParentDocId: 'a' });
    const h2 = pushNavHistory(
      h1,
      { docId: 'b', viaParentDocId: 'a' },
      { docId: 'c', viaParentDocId: 'b' }
    );
    const atB = moveNavHistoryToIndex(h2, 1);

    const branched = pushNavHistory(
      atB,
      { docId: 'b', viaParentDocId: 'a' },
      { docId: 'd', viaParentDocId: 'b' }
    );
    expect(branched.entries.map(e => e.docId)).toEqual(['a', 'b', 'd']);
    expect(branched.index).toBe(2);
    expect(canGoForward(branched)).toBe(false);
  });

  it('skips deleted/unavailable entries when searching back or forward', () => {
    const h1 = pushNavHistory(undefined, { docId: 'a' }, { docId: 'b' });
    const h2 = pushNavHistory(h1, { docId: 'b' }, { docId: 'c' });
    const h3 = pushNavHistory(h2, { docId: 'c' }, { docId: 'd' });

    const available = new Set(['a', 'd']);
    expect(findBackTarget(h3, id => available.has(id))).toEqual({
      index: 0,
      entry: { docId: 'a' }
    });

    const atA = moveNavHistoryToIndex(h3, 0);
    expect(findForwardTarget(atA, id => available.has(id))).toEqual({
      index: 3,
      entry: { docId: 'd' }
    });

    const noneAvailable = new Set(['d']);
    expect(findBackTarget(h3, id => noneAvailable.has(id))).toBeNull();
    expect(canGoBack(h3, id => noneAvailable.has(id))).toBe(false);
  });

  it('caps history at maxEntries keeping the most recent entries', () => {
    let history = pushNavHistory(undefined, { docId: 'd0' }, { docId: 'd1' }, 4);
    history = pushNavHistory(history, { docId: 'd1' }, { docId: 'd2' }, 4);
    history = pushNavHistory(history, { docId: 'd2' }, { docId: 'd3' }, 4);
    history = pushNavHistory(history, { docId: 'd3' }, { docId: 'd4' }, 4);

    expect(history.entries.map(e => e.docId)).toEqual(['d1', 'd2', 'd3', 'd4']);
    expect(history.index).toBe(3);
  });

  it('treats navigating to the same docId as a no-op', () => {
    const existing = pushNavHistory(undefined, { docId: 'a' }, { docId: 'b' });
    expect(pushNavHistory(existing, { docId: 'b' }, { docId: 'b' })).toBe(existing);
    expect(pushNavHistory(undefined, { docId: 'a' }, { docId: 'a' })).toEqual({
      entries: [{ docId: 'a' }],
      index: 0
    });
  });
});
