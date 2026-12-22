import type { BaseElement } from '@ext/whiteboard/shared/format';
import type { DrawContext, DrawOp } from '@ext/whiteboard/renderer/core/drawOps';
import type { Bounds } from '@ext/whiteboard/renderer/core/geometry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';

interface CacheEntry {
  readonly hash: string;
  readonly ops: readonly DrawOp[];
}

export interface DrawCache {
  getOps(el: BaseElement, def: ElementDefinition, ctx: DrawContext): readonly DrawOp[];
  invalidate(id?: string): void;
  prune(activeIds: ReadonlySet<string>): void;
  clear(): void;
  size(): number;
}

const POSITION_AND_GROUP_KEYS = new Set(['id', 'x', 'y', 'angle', 'groupIds']);

function canonicalizeForHash(value: unknown): unknown {
  if (typeof value === 'number') return value === 0 ? 0 : value;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeForHash);

  const sorted: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (val === undefined) continue;
    Object.defineProperty(sorted, key, {
      value: canonicalizeForHash(val),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return sorted;
}

function serializeLabelBox(labelBox: Bounds | undefined): string {
  if (!labelBox) return '';
  return `${labelBox.x},${labelBox.y},${labelBox.width},${labelBox.height}`;
}

/**
 * Compute a local-space cache key covering shape, size, style, element-specific
 * geometry/text, and optional bound label box while excluding world position `(x, y)`
 * and `angle`, so translating an element keeps its cached local `DrawOp[]`.
 */
export function computeLocalElementHash(el: BaseElement, labelBox?: Bounds): string {
  const localFields: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(el).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (POSITION_AND_GROUP_KEYS.has(key) || val === undefined) continue;
    Object.defineProperty(localFields, key, {
      value: canonicalizeForHash(val),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return `${JSON.stringify(localFields)}|${serializeLabelBox(labelBox)}`;
}

/** Per-board cache of local-space `DrawOp[]` keyed by element id + local geometry/style hash. */
export function createDrawCache(): DrawCache {
  const entries = new Map<string, CacheEntry>();

  return {
    getOps(el, def, ctx) {
      const hash = computeLocalElementHash(el, ctx.labelBox);
      const cached = entries.get(el.id);
      if (cached && cached.hash === hash) {
        return cached.ops;
      }
      const ops = def.draw(el, ctx);
      entries.set(el.id, { hash, ops });
      return ops;
    },
    invalidate(id) {
      if (id === undefined) {
        entries.clear();
      } else {
        entries.delete(id);
      }
    },
    prune(activeIds) {
      for (const id of entries.keys()) {
        if (!activeIds.has(id)) {
          entries.delete(id);
        }
      }
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    }
  };
}
