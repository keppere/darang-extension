import type { TextElement, WhiteboardElement } from '@ext/whiteboard/shared/format';

export interface SelectByGroupOptions {
  editingGroupId?: string;
  /** Ctrl/Cmd+click: select the single element inside its group without entering the group. */
  subselect?: boolean;
}

export interface GroupSelectionResult {
  selectedIds: string[];
  editingGroupId: string | undefined;
}

export interface EnterGroupResult extends GroupSelectionResult {
  entered: boolean;
}

function isBoundLabel(
  element: WhiteboardElement
): element is TextElement & { containerId: string } {
  return element.type === 'text' && (element as TextElement).containerId !== undefined;
}

function buildElementMap(elements: readonly WhiteboardElement[]): Map<string, WhiteboardElement> {
  const map = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    map.set(el.id, el);
  }
  return map;
}

function resolveClickTarget(
  element: WhiteboardElement | undefined,
  byId: ReadonlyMap<string, WhiteboardElement>
): WhiteboardElement | undefined {
  if (!element) return undefined;
  if (isBoundLabel(element)) {
    return byId.get(element.containerId) ?? element;
  }
  return element;
}

/** Return the outermost group id of an element, or `undefined` if ungrouped. */
export function getOutermostGroupId(element: WhiteboardElement): string | undefined {
  const groupIds = element.groupIds ?? [];
  return groupIds.length > 0 ? groupIds[groupIds.length - 1] : undefined;
}

/**
 * Return the group id that acts as the atomic selection unit for `element`
 * given the current `editingGroupId`. Returns `undefined` when `element` itself
 * should be selected individually.
 */
export function getActiveGroupId(
  element: WhiteboardElement,
  editingGroupId?: string
): string | undefined {
  const groupIds = element.groupIds ?? [];
  if (groupIds.length === 0) return undefined;

  if (editingGroupId === undefined) {
    return groupIds[groupIds.length - 1];
  }

  const idx = groupIds.indexOf(editingGroupId);
  if (idx === -1) {
    return groupIds[groupIds.length - 1];
  }
  return idx > 0 ? groupIds[idx - 1] : undefined;
}

/** Return all elements belonging to `groupId` in back-to-front scene order. */
export function getGroupElements(
  elements: readonly WhiteboardElement[],
  groupId: string
): WhiteboardElement[] {
  return elements.filter(el => (el.groupIds ?? []).includes(groupId));
}

/** Return the parent (enclosing) group id of `groupId`, or `undefined` at root level. */
export function getParentGroupId(
  elements: readonly WhiteboardElement[],
  groupId: string | undefined
): string | undefined {
  if (!groupId) return undefined;
  for (const el of elements) {
    const groupIds = el.groupIds ?? [];
    const idx = groupIds.indexOf(groupId);
    if (idx !== -1) {
      return idx + 1 < groupIds.length ? groupIds[idx + 1] : undefined;
    }
  }
  return undefined;
}

/** Step up one level from `currentEditingGroupId` (alias of `getParentGroupId`). */
export function exitGroup(
  elements: readonly WhiteboardElement[],
  currentEditingGroupId: string | undefined
): string | undefined {
  return getParentGroupId(elements, currentEditingGroupId);
}

function findCommonEditingGroup(
  elements: readonly WhiteboardElement[],
  clickedElement: WhiteboardElement,
  currentEditingGroupId: string | undefined
): string | undefined {
  if (!currentEditingGroupId) return undefined;
  const clickedGroups = clickedElement.groupIds ?? [];
  if (clickedGroups.includes(currentEditingGroupId)) {
    return currentEditingGroupId;
  }

  // Walk up the ancestor chain of `currentEditingGroupId` to find the deepest shared group.
  const carrier = elements.find(el => (el.groupIds ?? []).includes(currentEditingGroupId));
  if (!carrier) return undefined;
  const carrierGroups = carrier.groupIds ?? [];
  const startIdx = carrierGroups.indexOf(currentEditingGroupId);

  for (let i = startIdx + 1; i < carrierGroups.length; i += 1) {
    if (clickedGroups.includes(carrierGroups[i])) {
      return carrierGroups[i];
    }
  }
  return undefined;
}

/**
 * Resolve what should be selected when clicking `clickedId`, taking nested groups
 * and `editingGroupId` into account (plus `subselect` for Ctrl/Cmd+click).
 */
export function selectByGroup(
  elements: readonly WhiteboardElement[],
  clickedId: string,
  options: SelectByGroupOptions = {}
): GroupSelectionResult {
  const byId = buildElementMap(elements);
  const target = resolveClickTarget(byId.get(clickedId), byId);
  if (!target) {
    return { selectedIds: [], editingGroupId: options.editingGroupId };
  }

  if (options.subselect) {
    return {
      selectedIds: [target.id],
      editingGroupId: options.editingGroupId
    };
  }

  const nextEditingGroupId = findCommonEditingGroup(elements, target, options.editingGroupId);
  const activeGroupId = getActiveGroupId(target, nextEditingGroupId);
  if (activeGroupId === undefined) {
    return {
      selectedIds: [target.id],
      editingGroupId: nextEditingGroupId
    };
  }

  const selectedIds = elements
    .filter(el => !isBoundLabel(el) && (el.groupIds ?? []).includes(activeGroupId))
    .map(el => el.id);

  return {
    selectedIds: selectedIds.length > 0 ? selectedIds : [target.id],
    editingGroupId: nextEditingGroupId
  };
}

/**
 * Enter the next deeper group level containing `targetId` (on double-click)
 * and select the active sub-group or element inside it.
 */
export function enterGroup(
  elements: readonly WhiteboardElement[],
  targetId: string,
  currentEditingGroupId?: string
): EnterGroupResult {
  const byId = buildElementMap(elements);
  const target = resolveClickTarget(byId.get(targetId), byId);
  if (!target) {
    return { selectedIds: [], editingGroupId: currentEditingGroupId, entered: false };
  }

  const nextGroupToEnter = getActiveGroupId(target, currentEditingGroupId);
  if (nextGroupToEnter === undefined) {
    return {
      selectedIds: [target.id],
      editingGroupId: currentEditingGroupId,
      entered: false
    };
  }

  const selection = selectByGroup(elements, target.id, { editingGroupId: nextGroupToEnter });
  return {
    selectedIds: selection.selectedIds,
    editingGroupId: nextGroupToEnter,
    entered: true
  };
}

/**
 * Expand a set of element ids (e.g. from box selection) to include complete active groups
 * at the given `editingGroupId` level.
 */
export function expandSelectionToGroups(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  editingGroupId?: string
): string[] {
  if (selectedIds.length === 0) return [];
  const byId = buildElementMap(elements);
  const resultIds = new Set<string>();
  const activeGroups = new Set<string>();

  for (const id of selectedIds) {
    const target = resolveClickTarget(byId.get(id), byId);
    if (!target) continue;
    const activeGroup = getActiveGroupId(target, editingGroupId);
    if (activeGroup !== undefined) {
      activeGroups.add(activeGroup);
    } else {
      resultIds.add(target.id);
    }
  }

  const ordered: string[] = [];
  for (const el of elements) {
    if (isBoundLabel(el)) continue;
    const inGroup = (el.groupIds ?? []).some(gid => activeGroups.has(gid));
    if (inGroup || resultIds.has(el.id)) {
      ordered.push(el.id);
    }
  }
  return ordered;
}

/**
 * Group `selectedIds` under `newGroupId` (innermost-first invariant preserved).
 * When `editingGroupId` is active, inserts `newGroupId` directly inside `editingGroupId`
 * so nested subgroups remain enclosed by outer groups.
 */
export function groupElements(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  newGroupId: string,
  options: { editingGroupId?: string } = {}
): WhiteboardElement[] {
  if (selectedIds.length < 2 || newGroupId.length === 0) {
    return [...elements];
  }

  const byId = buildElementMap(elements);
  const targetIds = new Set<string>();

  for (const id of selectedIds) {
    const resolved = resolveClickTarget(byId.get(id), byId);
    if (!resolved || isBoundLabel(resolved)) continue;
    targetIds.add(resolved.id);
  }

  if (targetIds.size < 2) {
    return [...elements];
  }

  const { editingGroupId } = options;
  const expandedTargetIds = new Set<string>(targetIds);
  const activeUnits = new Set<string>();
  const activeGroupsToExpand = new Set<string>();

  for (const id of targetIds) {
    const el = byId.get(id);
    if (!el) continue;
    const activeGroup = getActiveGroupId(el, editingGroupId);
    if (activeGroup !== undefined) {
      activeUnits.add(activeGroup);
      activeGroupsToExpand.add(activeGroup);
    } else {
      activeUnits.add(el.id);
    }
  }
  if (activeUnits.size < 2) {
    return [...elements];
  }

  if (activeGroupsToExpand.size > 0) {
    for (const el of elements) {
      if (isBoundLabel(el)) continue;
      if ((el.groupIds ?? []).some(gid => activeGroupsToExpand.has(gid))) {
        expandedTargetIds.add(el.id);
      }
    }
  }

  let changed = false;
  const nextElements = elements.map(el => {
    if (!expandedTargetIds.has(el.id)) return el;
    const currentGroupIds = el.groupIds ?? [];
    if (currentGroupIds.includes(newGroupId)) return el;

    let nextGroupIds: string[];
    if (editingGroupId !== undefined) {
      const editIdx = currentGroupIds.indexOf(editingGroupId);
      if (editIdx !== -1) {
        nextGroupIds = [
          ...currentGroupIds.slice(0, editIdx),
          newGroupId,
          ...currentGroupIds.slice(editIdx)
        ];
      } else {
        nextGroupIds = [...currentGroupIds, newGroupId];
      }
    } else {
      nextGroupIds = [...currentGroupIds, newGroupId];
    }

    changed = true;
    return {
      ...el,
      groupIds: nextGroupIds
    };
  });

  return changed ? nextElements : [...elements];
}

/**
 * Ungroup one group level for `selectedIds` (outermost at root, or active child group inside
 * `editingGroupId`), removing the dissolved group id(s) from all members across `elements`.
 */
export function ungroupElements(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  options: { editingGroupId?: string } = {}
): WhiteboardElement[] {
  if (selectedIds.length === 0) return [...elements];
  const byId = buildElementMap(elements);
  const groupsToDissolve = new Set<string>();

  for (const id of selectedIds) {
    const el = resolveClickTarget(byId.get(id), byId);
    if (!el) continue;
    const activeGroup = getActiveGroupId(el, options.editingGroupId);
    if (activeGroup !== undefined) {
      groupsToDissolve.add(activeGroup);
    }
  }

  if (groupsToDissolve.size === 0) {
    return [...elements];
  }

  let changed = false;
  const nextElements = elements.map(el => {
    const currentGroupIds = el.groupIds ?? [];
    if (currentGroupIds.length === 0) return el;
    const filtered = currentGroupIds.filter(gid => !groupsToDissolve.has(gid));
    if (filtered.length === currentGroupIds.length) return el;
    changed = true;
    return {
      ...el,
      groupIds: filtered
    };
  });

  return changed ? nextElements : [...elements];
}
