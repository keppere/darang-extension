import { bestEffortSync } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const PAGE_TITLE_CACHE_KEY = 'darang.notebook.pageTitleCache';
const MAX_CACHED_PAGE_TITLES = 500;
const cacheLog = rootLog.child('notebook-page-title-cache');
const listeners = new Set<() => void>();

interface CachedPageTitleEntry {
  id: string;
  title: string;
}

let cachedRaw: string | null | undefined;
let cachedEntries: CachedPageTitleEntry[] = [];
let cachedMap = new Map<string, string>();

function parseCacheEntries(raw: string | null): CachedPageTitleEntry[] {
  if (!raw) return [];
  const parsed = bestEffortSync<unknown>(
    () => JSON.parse(raw),
    'parse cached page titles',
    cacheLog
  );
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: CachedPageTitleEntry[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as { id?: unknown; title?: unknown };
    if (typeof candidate.id !== 'string' || typeof candidate.title !== 'string') continue;
    const id = candidate.id.trim();
    const title = candidate.title.trim();
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, title });
    if (out.length >= MAX_CACHED_PAGE_TITLES) break;
  }
  return out;
}

function readRawStorage(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return (
    bestEffortSync(
      () => localStorage.getItem(PAGE_TITLE_CACHE_KEY),
      'read cached page titles',
      cacheLog
    ) ?? null
  );
}

function ensureLoaded(): void {
  const raw = readRawStorage();
  if (raw === cachedRaw) return;
  cachedRaw = raw;
  cachedEntries = parseCacheEntries(raw);
  cachedMap = new Map(cachedEntries.map(entry => [entry.id, entry.title]));
}

function persistEntries(entries: CachedPageTitleEntry[]): void {
  const serialized = JSON.stringify(entries);
  cachedRaw = serialized;
  cachedEntries = entries;
  cachedMap = new Map(entries.map(entry => [entry.id, entry.title]));
  if (typeof localStorage !== 'undefined') {
    bestEffortSync(
      () => localStorage.setItem(PAGE_TITLE_CACHE_KEY, serialized),
      'persist cached page titles',
      cacheLog
    );
  }
  for (const listener of listeners) {
    listener();
  }
}

/** Return the last known title seen on this device for `pageId`, if any. */
export function getKnownPageTitle(pageId: string): string | undefined {
  const normalizedId = pageId.trim();
  if (!normalizedId) return undefined;
  ensureLoaded();
  return cachedMap.get(normalizedId);
}

/** Record the latest known non-empty title for `pageId` in the per-device MRU cache. */
export function recordKnownPageTitle(pageId: string, title: string): void {
  recordKnownPageTitles([{ pageId, title }]);
}

/** Batch-record known page titles in the per-device MRU cache without touching parent documents. */
export function recordKnownPageTitles(entries: readonly { pageId: string; title: string }[]): void {
  if (entries.length === 0) return;
  ensureLoaded();

  let changed = false;
  let nextEntries = cachedEntries;

  for (const rawEntry of entries) {
    const id = rawEntry.pageId.trim();
    const title = rawEntry.title.trim();
    if (!id || !title) continue;
    if (cachedMap.get(id) === title && nextEntries[0]?.id === id) continue;
    if (cachedMap.get(id) === title) continue;

    if (!changed) {
      nextEntries = [...cachedEntries];
      changed = true;
    }
    nextEntries = [{ id, title }, ...nextEntries.filter(entry => entry.id !== id)].slice(
      0,
      MAX_CACHED_PAGE_TITLES
    );
    cachedMap.set(id, title);
  }

  if (changed) {
    persistEntries(nextEntries);
  }
}

/** Subscribe to per-device page title cache updates (for `useSyncExternalStore`). */
export function subscribeKnownPageTitles(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Clear the per-device page title cache (used in tests). */
export function clearKnownPageTitleCache(): void {
  cachedRaw = null;
  cachedEntries = [];
  cachedMap = new Map();
  if (typeof localStorage !== 'undefined') {
    bestEffortSync(
      () => localStorage.removeItem(PAGE_TITLE_CACHE_KEY),
      'clear cached page titles',
      cacheLog
    );
  }
  for (const listener of listeners) {
    listener();
  }
}
