import type { WhiteboardScene } from './format';
import { FORBIDDEN_PROTOTYPE_KEYS, parseScene } from './parse';

export interface WhiteboardSnapshotRef {
  name: string;
  content: string;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalizeValue(value: unknown): unknown {
  if (typeof value === 'number') {
    // JSON serialises -0 as 0, so treat -0 and 0 identically.
    return value === 0 ? 0 : value;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : canonicalizeValue(item)));
  }

  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record)
    .filter(key => !FORBIDDEN_PROTOTYPE_KEYS.has(key) && record[key] !== undefined)
    .sort(compareStrings);

  const canonical: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    Object.defineProperty(canonical, key, {
      value: canonicalizeValue(record[key]),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return canonical;
}

/**
 * Deterministic JSON representation with object keys sorted recursively at every depth
 * and `-0` normalised to `0`. Preserves array order (which encodes layer and point order)
 * as well as unknown fields and unknown element types.
 */
export function canonicalWhiteboardJson(scene: WhiteboardScene): string {
  return JSON.stringify(canonicalizeValue(scene));
}

/** Canonical comparison of two in-memory whiteboard scenes, independent of object key order. */
export function areWhiteboardScenesEquivalent(a: WhiteboardScene, b: WhiteboardScene): boolean {
  return canonicalWhiteboardJson(a) === canonicalWhiteboardJson(b);
}

/**
 * Canonical comparison of two serialised whiteboard JSON strings.
 * Fails closed (`false`) if either payload is unreadable and they are not byte-identical.
 */
export function areWhiteboardContentsEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  const parsedA = parseScene(a);
  if (parsedA.kind === 'error') return false;
  const parsedB = parseScene(b);
  if (parsedB.kind === 'error') return false;
  return areWhiteboardScenesEquivalent(parsedA.scene, parsedB.scene);
}

/**
 * Canonical comparison of two whiteboard document snapshots (`name` and `content`),
 * for use by cloud sync conflict resolution.
 */
export function areWhiteboardSnapshotsEquivalent(
  a: WhiteboardSnapshotRef,
  b: WhiteboardSnapshotRef
): boolean {
  if (a.name !== b.name) return false;
  return areWhiteboardContentsEquivalent(a.content, b.content);
}
