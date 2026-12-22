// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearKnownPageTitleCache,
  getKnownPageTitle,
  recordKnownPageTitle,
  recordKnownPageTitles,
  subscribeKnownPageTitles
} from '@ext/notebook/renderer/notebookPageTitleCache';

describe('notebookPageTitleCache', () => {
  beforeEach(() => {
    localStorage.clear();
    clearKnownPageTitleCache();
  });

  it('stores and retrieves last known titles across reloads and ignores malformed storage', () => {
    expect(getKnownPageTitle('page-1')).toBeUndefined();

    const listener = vi.fn();
    const unsub = subscribeKnownPageTitles(listener);

    recordKnownPageTitle('page-1', 'Untitled');
    expect(getKnownPageTitle('page-1')).toBe('Untitled');
    expect(listener).toHaveBeenCalledTimes(1);

    // Updating the title overwrites the previous entry.
    recordKnownPageTitle('page-1', 'Sibling A');
    expect(getKnownPageTitle('page-1')).toBe('Sibling A');
    expect(listener).toHaveBeenCalledTimes(2);

    // Duplicate writes with the same title do not re-notify.
    recordKnownPageTitle('page-1', 'Sibling A');
    expect(listener).toHaveBeenCalledTimes(2);

    // Blank titles are ignored so clearing an input mid-edit does not wipe the last known title.
    recordKnownPageTitle('page-1', '   ');
    expect(getKnownPageTitle('page-1')).toBe('Sibling A');

    unsub();

    // Malformed localStorage falls back safely without throwing.
    localStorage.setItem('darang.notebook.pageTitleCache', '{bad json');
    expect(getKnownPageTitle('page-1')).toBeUndefined();

    recordKnownPageTitles([
      { pageId: 'page-2', title: 'Alpha' },
      { pageId: 'page-3', title: 'Beta' }
    ]);
    expect(getKnownPageTitle('page-2')).toBe('Alpha');
    expect(getKnownPageTitle('page-3')).toBe('Beta');
  });
});
