import type {
  TextElement,
  WhiteboardElement,
  WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { getActiveGroupId, getOutermostGroupId } from './grouping';

export type ZOrderOperation = 'forward' | 'backward' | 'front' | 'back';

export interface ReorderOptions {
  editingGroupId?: string;
}

interface LayerUnit {
  key: string;
  items: WhiteboardElement[];
  selected: boolean;
}

function isLabelElement(
  element: WhiteboardElement
): element is TextElement & { containerId: string } {
  return element.type === 'text' && (element as TextElement).containerId !== undefined;
}

function buildLabelsByContainer(elements: readonly WhiteboardElement[]): {
  labelsByContainer: Map<string, WhiteboardElement[]>;
  pairedLabelIds: Set<string>;
} {
  const byId = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    byId.set(el.id, el);
  }
  const labelsByContainer = new Map<string, WhiteboardElement[]>();
  const pairedLabelIds = new Set<string>();

  for (const el of elements) {
    if (!isLabelElement(el)) continue;
    const container = byId.get(el.containerId);
    if (!container || container.id === el.id || isLabelElement(container)) continue;
    const list = labelsByContainer.get(el.containerId);
    if (list) {
      list.push(el);
    } else {
      labelsByContainer.set(el.containerId, [el]);
    }
    pairedLabelIds.add(el.id);
  }

  return { labelsByContainer, pairedLabelIds };
}

function buildAtomicUnits(
  elements: readonly WhiteboardElement[],
  selectedSet: ReadonlySet<string>,
  getUnitKey: (el: WhiteboardElement) => string
): LayerUnit[] {
  const { labelsByContainer, pairedLabelIds } = buildLabelsByContainer(elements);
  const units: LayerUnit[] = [];
  const unitByKey = new Map<string, LayerUnit>();

  for (const el of elements) {
    if (pairedLabelIds.has(el.id)) continue;

    const key = getUnitKey(el);
    const attached = labelsByContainer.get(el.id);
    const isItemSelected =
      selectedSet.has(el.id) || (attached?.some(lbl => selectedSet.has(lbl.id)) ?? false);

    let unit = unitByKey.get(key);
    if (!unit) {
      unit = { key, items: [], selected: false };
      unitByKey.set(key, unit);
      units.push(unit);
    }

    unit.items.push(el);
    if (attached) {
      for (const lbl of attached) {
        unit.items.push(lbl);
      }
    }
    if (isItemSelected) {
      unit.selected = true;
    }
  }

  return units;
}

function reorderUnits(units: LayerUnit[], operation: ZOrderOperation): LayerUnit[] {
  const result = [...units];
  const n = result.length;

  switch (operation) {
    case 'front': {
      const unselected = result.filter(u => !u.selected);
      const selected = result.filter(u => u.selected);
      return [...unselected, ...selected];
    }
    case 'back': {
      const selected = result.filter(u => u.selected);
      const unselected = result.filter(u => !u.selected);
      return [...selected, ...unselected];
    }
    case 'forward': {
      for (let i = n - 2; i >= 0; i -= 1) {
        if (result[i].selected && !result[i + 1].selected) {
          const tmp = result[i];
          result[i] = result[i + 1];
          result[i + 1] = tmp;
        }
      }
      return result;
    }
    case 'backward': {
      for (let i = 1; i < n; i += 1) {
        if (result[i].selected && !result[i - 1].selected) {
          const tmp = result[i];
          result[i] = result[i - 1];
          result[i - 1] = tmp;
        }
      }
      return result;
    }
    default: {
      const exhaustive: never = operation;
      throw new Error(`Unsupported z-order operation: ${String(exhaustive)}`);
    }
  }
}

function flattenUnits(units: readonly LayerUnit[]): WhiteboardElement[] {
  const out: WhiteboardElement[] = [];
  for (const unit of units) {
    for (const item of unit.items) {
      out.push(item);
    }
  }
  return out;
}

function arraysIdenticalByRef(
  a: readonly WhiteboardElement[],
  b: readonly WhiteboardElement[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Reorder `selectedIds` in back-to-front layer order (`0` = back, `length - 1` = front).
 * Keeps container labels directly above their containers and keeps group members together.
 * When `editingGroupId` is active and selected elements belong to it, reorders only within
 * that group without escaping or splitting the enclosing group.
 */
export function reorderElements(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  operation: ZOrderOperation,
  options: ReorderOptions = {}
): WhiteboardElement[] {
  if (elements.length <= 1 || selectedIds.length === 0) {
    return [...elements];
  }

  const { labelsByContainer, pairedLabelIds } = buildLabelsByContainer(elements);
  const selectedSet = new Set(selectedIds);
  for (const el of elements) {
    if (pairedLabelIds.has(el.id) && selectedSet.has(el.id) && isLabelElement(el)) {
      selectedSet.add(el.containerId);
    }
  }
  const { editingGroupId } = options;

  const hasSelectionInsideEditingGroup =
    editingGroupId !== undefined &&
    elements.some(el => selectedSet.has(el.id) && (el.groupIds ?? []).includes(editingGroupId));

  if (editingGroupId !== undefined && hasSelectionInsideEditingGroup) {
    const insideItems: WhiteboardElement[] = [];
    const outsideTemplate: Array<WhiteboardElement | 'EDIT_GROUP_SLOT'> = [];
    let insertedSlot = false;

    for (const el of elements) {
      if (pairedLabelIds.has(el.id)) continue;
      if ((el.groupIds ?? []).includes(editingGroupId)) {
        if (!insertedSlot) {
          outsideTemplate.push('EDIT_GROUP_SLOT');
          insertedSlot = true;
        }
        insideItems.push(el);
        const attached = labelsByContainer.get(el.id);
        if (attached) {
          for (const lbl of attached) insideItems.push(lbl);
        }
      } else {
        outsideTemplate.push(el);
        const attached = labelsByContainer.get(el.id);
        if (attached) {
          for (const lbl of attached) outsideTemplate.push(lbl);
        }
      }
    }

    const innerUnits = buildAtomicUnits(
      insideItems,
      selectedSet,
      el => getActiveGroupId(el, editingGroupId) ?? el.id
    );
    const reorderedInner = flattenUnits(reorderUnits(innerUnits, operation));

    const combined: WhiteboardElement[] = [];
    for (const slot of outsideTemplate) {
      if (slot === 'EDIT_GROUP_SLOT') {
        for (const inner of reorderedInner) combined.push(inner);
      } else {
        combined.push(slot);
      }
    }
    return arraysIdenticalByRef(elements, combined) ? [...elements] : combined;
  }

  const units = buildAtomicUnits(elements, selectedSet, el => getOutermostGroupId(el) ?? el.id);
  const anySelected = units.some(u => u.selected);
  if (!anySelected) return [...elements];

  const reordered = flattenUnits(reorderUnits(units, operation));
  return arraysIdenticalByRef(elements, reordered) ? [...elements] : reordered;
}

/** Scene-level wrapper around `reorderElements`; returns the same `scene` reference on no-op. */
export function reorderScene(
  scene: WhiteboardScene,
  selectedIds: readonly string[],
  operation: ZOrderOperation,
  options: ReorderOptions = {}
): WhiteboardScene {
  const nextElements = reorderElements(scene.elements, selectedIds, operation, options);
  if (arraysIdenticalByRef(scene.elements, nextElements)) {
    return scene;
  }
  return {
    ...scene,
    elements: nextElements
  };
}
