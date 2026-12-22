import { bestEffortSync } from '@shared/utils/async';
import { isNoteColorId, type NoteColorId } from '@ext/notebook/renderer/noteColors';
import { log } from '@host/renderer/log';

export type NoteColorKind = 'text' | 'background';

export interface RecentNoteColor {
  kind: NoteColorKind;
  color: NoteColorId;
}

const RECENT_COLORS_KEY = 'darang.notebook.recentColors';
const MAX_RECENT_COLORS = 5;
const colorLog = log.child('notebook-colors');
const listeners = new Set<() => void>();

let cachedRaw: string | null | undefined;
let cachedList: RecentNoteColor[] = [];

function parseRecentColors(raw: string | null): RecentNoteColor[] {
  if (!raw) return [];
  const parsed = bestEffortSync<unknown>(
    () => JSON.parse(raw),
    'parse recent notebook colours',
    colorLog
  );
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: RecentNoteColor[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as { kind?: unknown; color?: unknown };
    if (candidate.kind !== 'text' && candidate.kind !== 'background') continue;
    if (!isNoteColorId(candidate.color)) continue;
    const key = `${candidate.kind}:${candidate.color}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: candidate.kind, color: candidate.color });
    if (out.length >= MAX_RECENT_COLORS) break;
  }
  return out;
}

function readRawStorage(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return (
    bestEffortSync(
      () => localStorage.getItem(RECENT_COLORS_KEY),
      'read recent notebook colours',
      colorLog
    ) ?? null
  );
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Return the MRU list of recently used non-default notebook colours (newest first, up to 5). */
export function loadRecentNoteColors(): readonly RecentNoteColor[] {
  const raw = readRawStorage();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedList = parseRecentColors(raw);
  }
  return cachedList;
}

/** Record a recently applied colour at the front of the MRU list and persist it. */
export function recordRecentNoteColor(entry: RecentNoteColor): readonly RecentNoteColor[] {
  if (!isNoteColorId(entry.color)) return loadRecentNoteColors();
  const current = loadRecentNoteColors();
  const next = [
    entry,
    ...current.filter(item => !(item.kind === entry.kind && item.color === entry.color))
  ].slice(0, MAX_RECENT_COLORS);
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedList = next;
  if (typeof localStorage !== 'undefined') {
    bestEffortSync(
      () => localStorage.setItem(RECENT_COLORS_KEY, serialized),
      'persist recent notebook colours',
      colorLog
    );
  }
  notifyListeners();
  return cachedList;
}

/** Return the most recently applied notebook colour, or `null` if none has been recorded. */
export function getLastUsedNoteColor(): RecentNoteColor | null {
  return loadRecentNoteColors()[0] ?? null;
}

/** Subscribe to recent colour updates (for `useSyncExternalStore`). */
export function subscribeRecentNoteColors(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Clear recent notebook colours (used in tests). */
export function clearRecentNoteColors(): void {
  cachedRaw = null;
  cachedList = [];
  if (typeof localStorage !== 'undefined') {
    bestEffortSync(
      () => localStorage.removeItem(RECENT_COLORS_KEY),
      'clear recent notebook colours',
      colorLog
    );
  }
  notifyListeners();
}
