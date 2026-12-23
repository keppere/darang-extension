import { isMap, isScalar, isSeq, parseDocument, type Document } from 'yaml';
import type { EditControl, EditPath } from '../overview/types';
import { REMOVE } from './controls';
import { pathKey, readAt } from './paths';
import { isRecord } from '@shared/utils/guards';

export type DraftControl = EditControl | { type: 'map' } | { type: 'list' };

export interface DraftEntry {
  path: EditPath;
  control: DraftControl;
  value: unknown;
  base: unknown;
}

export interface Draft {
  entries: ReadonlyMap<string, DraftEntry>;
}

/** Recursively canonicalizes an object with sorted keys for deterministic comparison. */
export const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value as Record<string, unknown>)
            .sort()
            .map(key => [key, canonical((value as Record<string, unknown>)[key])])
        )
      : value;

/** Deep equality comparison between two JSON/YAML values. */
export const deepEqual = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Checks whether two values are equivalent, treating `undefined` and `REMOVE` as equal.
 */
function valuesEquivalent(a: unknown, b: unknown): boolean {
  const normA = a === REMOVE ? undefined : a;
  const normB = b === REMOVE ? undefined : b;
  if (normA === undefined && normB === undefined) return true;
  if (normA === undefined || normB === undefined) return false;
  return deepEqual(normA, normB);
}

/** Creates a fresh, empty draft. */
export function emptyDraft(): Draft {
  return { entries: new Map() };
}

/**
 * Records or updates an edit in the draft.
 * - Captures `base` from `liveObject` only on the first edit of that path.
 * - Editing back to the original `base` removes the entry from the draft.
 * - Rejects edits to Secret data / stringData by throwing an Error.
 */
export function setEntry(
  draft: Draft,
  edit: { path: EditPath; control: DraftControl },
  value: unknown,
  liveObject: unknown,
  kind?: string
): Draft {
  // The caller says the kind, and so does the object: either one being a Secret is enough.
  const liveKind =
    isRecord(liveObject) && typeof liveObject.kind === 'string' ? liveObject.kind : undefined;
  if (
    (kind === 'Secret' || liveKind === 'Secret') &&
    edit.path.length > 0 &&
    (edit.path[0] === 'data' || edit.path[0] === 'stringData')
  ) {
    throw new Error('A Secret is not edited here');
  }

  const key = pathKey(edit.path);
  const existing = draft.entries.get(key);
  const base = existing !== undefined ? existing.base : readAt(liveObject, edit.path);

  if (valuesEquivalent(value, base)) {
    if (!existing) return draft;
    const next = new Map(draft.entries);
    next.delete(key);
    return { entries: next };
  }

  const next = new Map(draft.entries);
  next.set(key, {
    path: edit.path,
    control: edit.control,
    value,
    base
  });
  return { entries: next };
}

/** Reverts a specific draft entry by path. */
export function revertEntry(draft: Draft, path: EditPath): Draft {
  const key = pathKey(path);
  if (!draft.entries.has(key)) return draft;
  const next = new Map(draft.entries);
  next.delete(key);
  return { entries: next };
}

/** Discards all entries in the draft. */
export function discard(): Draft {
  return emptyDraft();
}

/** True when the draft contains any uncommitted edits. */
export function isDirty(draft: Draft): boolean {
  return draft.entries.size > 0;
}

/** Number of uncommitted edits. */
export function dirtyCount(draft: Draft): number {
  return draft.entries.size;
}

/** List of all draft entry keys. */
export function dirtyKeys(draft: Draft): string[] {
  return Array.from(draft.entries.keys());
}

/** Gets a single draft entry by path. */
export function getEntry(draft: Draft, path: EditPath): DraftEntry | undefined {
  return draft.entries.get(pathKey(path));
}

/**
 * Detects conflicts between the draft and a current live object.
 * Returns keys of entries where the live object's current value has diverged
 * from `base` AND does not match the newly drafted `value`.
 */
export function detectConflicts(draft: Draft, liveObject: unknown): string[] {
  const conflicts: string[] = [];
  for (const [key, entry] of draft.entries) {
    const current = readAt(liveObject, entry.path);
    if (!valuesEquivalent(current, entry.base) && !valuesEquivalent(current, entry.value)) {
      conflicts.push(key);
    }
  }
  return conflicts;
}

/**
 * Summarizes the unsaved changes in the draft.
 */
export function describeChanges(
  draft: Draft,
  liveObject?: unknown
): Array<{ key: string; label: string; before: unknown; after: unknown }> {
  const changes: Array<{ key: string; label: string; before: unknown; after: unknown }> = [];
  for (const [key, entry] of draft.entries) {
    const lastStep = entry.path[entry.path.length - 1];
    let label = key;
    if (typeof lastStep === 'string') {
      label = lastStep;
    } else if (typeof lastStep === 'number') {
      label = `[${lastStep}]`;
    } else if (lastStep && typeof lastStep === 'object') {
      label = String(lastStep.value);
    }
    const before =
      liveObject !== undefined && liveObject !== null ? readAt(liveObject, entry.path) : entry.base;
    changes.push({
      key,
      label,
      before,
      after: entry.value
    });
  }
  return changes;
}

/**
 * Resolves an EditPath down a YAML Document.
 * `{key, value}` steps are resolved dynamically by finding the matching item in the current sequence.
 */
function resolveDocumentPath(
  doc: Document,
  path: EditPath
): { resolvedPath: (string | number)[]; isStale: boolean } {
  const resolved: (string | number)[] = [];
  for (let i = 0; i < path.length; i++) {
    const step = path[i];
    if (typeof step === 'string') {
      const current = doc.getIn(resolved, true);
      if (current && isSeq(current)) {
        return { resolvedPath: [], isStale: true };
      }
      if (current && isScalar(current)) {
        // `labels:` with nothing after it is a null, which is an empty map waiting to be filled; any other scalar is in the way.
        if (current.value !== null && current.value !== undefined) {
          return { resolvedPath: [], isStale: true };
        }
        doc.setIn(resolved, doc.createNode({}));
      }
      resolved.push(step);
    } else if (typeof step === 'number') {
      const current = doc.getIn(resolved, true);
      if (!current || !isSeq(current)) {
        return { resolvedPath: [], isStale: true };
      }
      if (step < 0 || step >= current.items.length) {
        return { resolvedPath: [], isStale: true };
      }
      resolved.push(step);
    } else {
      // step is { key: string; value: string | number }
      const current = doc.getIn(resolved, true);
      if (!current || !isSeq(current)) {
        return { resolvedPath: [], isStale: true };
      }
      const targetStr = String(step.value);
      let foundIndex = -1;
      for (let idx = 0; idx < current.items.length; idx++) {
        const itemVal = doc.getIn([...resolved, idx, step.key]);
        if (itemVal !== undefined && itemVal !== null && String(itemVal) === targetStr) {
          foundIndex = idx;
          break;
        }
      }
      if (foundIndex === -1) {
        return { resolvedPath: [], isStale: true };
      }
      resolved.push(foundIndex);
    }
  }
  return { resolvedPath: resolved, isStale: false };
}

/**
 * Deletes a field and removes parent maps that became empty as a result.
 * Never deletes the root, metadata, or list items.
 */
function deleteFieldAndPrune(doc: Document, resolvedPath: (string | number)[]): void {
  if (doc.getIn(resolvedPath) === undefined) {
    return;
  }
  doc.deleteIn(resolvedPath);
  for (let depth = resolvedPath.length - 1; depth >= 1; depth--) {
    // The sections under the root (`spec`, `data`, `metadata`…) stay even when empty: removing the last field of a
    // spec must not remove the spec.
    if (depth === 1) break;
    const parentPath = resolvedPath.slice(0, depth);
    const lastSeg = parentPath[parentPath.length - 1];
    if (typeof lastSeg === 'number') break; // do not delete list items
    if (lastSeg === 'metadata') break; // do not delete metadata
    const parent = doc.getIn(parentPath, true);
    if (isMap(parent) && parent.items.length === 0) {
      doc.deleteIn(parentPath);
    } else {
      break;
    }
  }
}

/**
 * Applies the draft entries to a YAML manifest string in key order.
 * - Preserves existing comments, order and quoting via the YAML Document AST.
 * - Automatically creates missing parents.
 * - Deletes REMOVE fields and prunes empty parent maps.
 * - Stale path steps (e.g. nonexistent list items or out-of-bounds indices) are skipped and reported.
 * - Never throws.
 */
export function applyDraft(yamlText: string, draft: Draft): { yaml: string; stale: string[] } {
  if (draft.entries.size === 0) {
    return { yaml: yamlText, stale: [] };
  }

  const sortedEntries = Array.from(draft.entries.entries()).sort(([a], [b]) => a.localeCompare(b));

  let doc: Document;
  try {
    doc = parseDocument(yamlText);
    if (doc.errors.length > 0) {
      return {
        yaml: yamlText,
        stale: sortedEntries.map(([key]) => key)
      };
    }
  } catch {
    return {
      yaml: yamlText,
      stale: sortedEntries.map(([key]) => key)
    };
  }

  const stale: string[] = [];

  for (const [key, entry] of sortedEntries) {
    try {
      const { resolvedPath, isStale } = resolveDocumentPath(doc, entry.path);
      if (isStale) {
        stale.push(key);
        continue;
      }

      if (entry.value === REMOVE) {
        deleteFieldAndPrune(doc, resolvedPath);
      } else {
        doc.setIn(resolvedPath, entry.value);
      }
    } catch {
      stale.push(key);
    }
  }

  try {
    return {
      yaml: doc.toString({ lineWidth: 0 }),
      stale
    };
  } catch {
    return {
      yaml: yamlText,
      stale: sortedEntries.map(([key]) => key)
    };
  }
}
