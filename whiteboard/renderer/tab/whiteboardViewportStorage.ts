import type { ViewportState } from '@ext/whiteboard/renderer/core/editorContext';

const VIEWPORT_STORAGE_PREFIX = 'darang:wb:viewport:';

function isValidViewport(value: unknown): value is ViewportState {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.scrollX === 'number' &&
    Number.isFinite(candidate.scrollX) &&
    typeof candidate.scrollY === 'number' &&
    Number.isFinite(candidate.scrollY) &&
    typeof candidate.zoom === 'number' &&
    Number.isFinite(candidate.zoom) &&
    candidate.zoom > 0
  );
}

/** Reads the last persisted viewport for `docId`, or `undefined` if absent, corrupt, or storage fails. */
export function loadStoredWhiteboardViewport(docId: string | undefined): ViewportState | undefined {
  if (!docId) return undefined;
  try {
    const raw = localStorage.getItem(`${VIEWPORT_STORAGE_PREFIX}${docId}`);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return isValidViewport(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Persists `viewport` for `docId`, ignoring quota or restricted-storage failures. */
export function saveStoredWhiteboardViewport(
  docId: string | undefined,
  viewport: ViewportState
): void {
  if (!docId || !isValidViewport(viewport)) return;
  try {
    localStorage.setItem(`${VIEWPORT_STORAGE_PREFIX}${docId}`, JSON.stringify(viewport));
  } catch {
    // Ignore quota or disabled localStorage errors; viewport persistence is best-effort.
  }
}

/** Removes any stored viewport entry when a whiteboard document is deleted. */
export function clearStoredWhiteboardViewport(docId: string | undefined): void {
  if (!docId) return;
  try {
    localStorage.removeItem(`${VIEWPORT_STORAGE_PREFIX}${docId}`);
  } catch {
    // Ignore storage access errors during cleanup.
  }
}
