import { isRecord } from '@shared/utils/guards';
import type { WhiteboardElement, WhiteboardScene } from '@ext/whiteboard/shared/format';
import { FORBIDDEN_PROTOTYPE_KEYS } from '@ext/whiteboard/shared/parse';

export interface HistoryElementUpdate {
  readonly id: string;
  readonly before: WhiteboardElement;
  readonly after: WhiteboardElement;
}

export interface HistorySceneFieldPatch {
  readonly key: string;
  readonly hasBefore: boolean;
  readonly before: unknown;
  readonly hasAfter: boolean;
  readonly after: unknown;
}

export interface HistoryEntry {
  readonly description?: string;
  readonly added: readonly WhiteboardElement[];
  readonly removed: readonly WhiteboardElement[];
  readonly updated: readonly HistoryElementUpdate[];
  readonly orderBefore?: readonly string[];
  readonly orderAfter?: readonly string[];
  readonly sceneFields: readonly HistorySceneFieldPatch[];
}

export interface WhiteboardHistory {
  push(before: WhiteboardScene, after: WhiteboardScene, description?: string): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(current: WhiteboardScene): WhiteboardScene | undefined;
  redo(current: WhiteboardScene): WhiteboardScene | undefined;
  clear(): void;
  getUndoDepth(): number;
  getRedoDepth(): number;
}

export interface WhiteboardHistoryOptions {
  maxEntries?: number;
}

const DEFAULT_MAX_HISTORY = 100;

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;

  const keysA = Object.keys(a).filter(k => !FORBIDDEN_PROTOTYPE_KEYS.has(k) && a[k] !== undefined);
  const keysB = Object.keys(b).filter(k => !FORBIDDEN_PROTOTYPE_KEYS.has(k) && b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !valuesEqual(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

function diffSceneFields(
  before: WhiteboardScene,
  after: WhiteboardScene
): HistorySceneFieldPatch[] {
  const beforeEntries = new Map<string, unknown>();
  for (const [key, val] of Object.entries(before)) {
    if (key === 'elements' || FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
    beforeEntries.set(key, val);
  }

  const afterEntries = new Map<string, unknown>();
  for (const [key, val] of Object.entries(after)) {
    if (key === 'elements' || FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
    afterEntries.set(key, val);
  }

  const keys = new Set([...beforeEntries.keys(), ...afterEntries.keys()]);
  const patches: HistorySceneFieldPatch[] = [];

  for (const key of keys) {
    const hasBefore = beforeEntries.has(key);
    const hasAfter = afterEntries.has(key);
    const bVal = beforeEntries.get(key);
    const aVal = afterEntries.get(key);
    if (hasBefore !== hasAfter || !valuesEqual(bVal, aVal)) {
      patches.push({
        key,
        hasBefore,
        before: bVal,
        hasAfter,
        after: aVal
      });
    }
  }
  return patches;
}

/**
 * Compute a compact reversible patch between two immutable `WhiteboardScene` snapshots,
 * capturing element additions, removals, updates, and layer order changes.
 * Returns `null` when both scenes have identical elements, order, and metadata.
 */
export function diffWhiteboardScenes(
  before: WhiteboardScene,
  after: WhiteboardScene,
  description?: string
): HistoryEntry | null {
  const beforeMap = new Map<string, WhiteboardElement>();
  const beforeOrder: string[] = [];
  for (const el of before.elements) {
    beforeMap.set(el.id, el);
    beforeOrder.push(el.id);
  }

  const afterMap = new Map<string, WhiteboardElement>();
  const afterOrder: string[] = [];
  for (const el of after.elements) {
    afterMap.set(el.id, el);
    afterOrder.push(el.id);
  }

  const added: WhiteboardElement[] = [];
  const removed: WhiteboardElement[] = [];
  const updated: HistoryElementUpdate[] = [];

  for (const [id, afterEl] of afterMap) {
    const beforeEl = beforeMap.get(id);
    if (!beforeEl) {
      added.push(afterEl);
    } else if (beforeEl !== afterEl && !valuesEqual(beforeEl, afterEl)) {
      updated.push({ id, before: beforeEl, after: afterEl });
    }
  }

  for (const [id, beforeEl] of beforeMap) {
    if (!afterMap.has(id)) {
      removed.push(beforeEl);
    }
  }

  const orderChanged = !arraysEqual(beforeOrder, afterOrder);
  const sceneFields = diffSceneFields(before, after);

  if (
    added.length === 0 &&
    removed.length === 0 &&
    updated.length === 0 &&
    !orderChanged &&
    sceneFields.length === 0
  ) {
    return null;
  }

  return {
    description,
    added,
    removed,
    updated,
    ...(orderChanged ? { orderBefore: beforeOrder, orderAfter: afterOrder } : {}),
    sceneFields
  };
}

function applyEntry(
  scene: WhiteboardScene,
  entry: HistoryEntry,
  direction: 'undo' | 'redo'
): WhiteboardScene {
  const map = new Map<string, WhiteboardElement>();
  const currentOrder: string[] = [];
  for (const el of scene.elements) {
    map.set(el.id, el);
    currentOrder.push(el.id);
  }

  if (direction === 'undo') {
    for (const el of entry.added) map.delete(el.id);
    for (const el of entry.removed) map.set(el.id, el);
    for (const patch of entry.updated) map.set(patch.id, patch.before);
  } else {
    for (const el of entry.removed) map.delete(el.id);
    for (const el of entry.added) map.set(el.id, el);
    for (const patch of entry.updated) map.set(patch.id, patch.after);
  }

  const targetOrder =
    direction === 'undo' ? (entry.orderBefore ?? currentOrder) : (entry.orderAfter ?? currentOrder);

  const elements: WhiteboardElement[] = [];
  for (const id of targetOrder) {
    const el = map.get(id);
    if (el) elements.push(el);
  }

  const nextScene: WhiteboardScene = {
    type: scene.type,
    version: scene.version,
    elements
  };
  const patchedKeys = new Set(entry.sceneFields.map(field => field.key));

  for (const [key, val] of Object.entries(scene)) {
    if (
      key === 'elements' ||
      key === 'type' ||
      key === 'version' ||
      patchedKeys.has(key) ||
      FORBIDDEN_PROTOTYPE_KEYS.has(key)
    ) {
      continue;
    }
    Object.defineProperty(nextScene, key, {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true
    });
  }

  for (const field of entry.sceneFields) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(field.key)) continue;
    const keep = direction === 'undo' ? field.hasBefore : field.hasAfter;
    const val = direction === 'undo' ? field.before : field.after;
    if (keep) {
      Object.defineProperty(nextScene, field.key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
  }

  return nextScene;
}

/** Bounded undo/redo stack storing element patches and layer order transitions. */
export function createWhiteboardHistory(options: WhiteboardHistoryOptions = {}): WhiteboardHistory {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_HISTORY);
  const undoStack: HistoryEntry[] = [];
  const redoStack: HistoryEntry[] = [];

  return {
    push(before, after, description) {
      const entry = diffWhiteboardScenes(before, after, description);
      if (!entry) return false;
      undoStack.push(entry);
      if (undoStack.length > maxEntries) {
        undoStack.shift();
      }
      redoStack.length = 0;
      return true;
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    undo(current) {
      const entry = undoStack.pop();
      if (!entry) return undefined;
      redoStack.push(entry);
      return applyEntry(current, entry, 'undo');
    },
    redo(current) {
      const entry = redoStack.pop();
      if (!entry) return undefined;
      undoStack.push(entry);
      return applyEntry(current, entry, 'redo');
    },
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
    },
    getUndoDepth() {
      return undoStack.length;
    },
    getRedoDepth() {
      return redoStack.length;
    }
  };
}
