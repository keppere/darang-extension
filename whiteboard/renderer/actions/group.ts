import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import {
  expandSelectionToGroups,
  getActiveGroupId,
  groupElements,
  ungroupElements
} from '@ext/whiteboard/renderer/core/grouping';
import {
  isBoundLabelElement,
  resolveSelectableElement
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ActionDefinition } from './types';

function canGroupSelection(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  editingGroupId?: string
): boolean {
  if (selectedIds.length < 2) return false;
  const byId = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    byId.set(el.id, el);
  }
  const units = new Set<string>();
  for (const id of selectedIds) {
    const raw = byId.get(id);
    if (!raw) continue;
    const resolved = resolveSelectableElement(raw, byId);
    if (isBoundLabelElement(resolved)) continue;
    units.add(getActiveGroupId(resolved, editingGroupId) ?? resolved.id);
    if (units.size >= 2) return true;
  }
  return false;
}

function canUngroupSelection(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[],
  editingGroupId?: string
): boolean {
  if (selectedIds.length === 0) return false;
  const byId = new Map<string, WhiteboardElement>();
  for (const el of elements) {
    byId.set(el.id, el);
  }
  for (const id of selectedIds) {
    const raw = byId.get(id);
    if (!raw) continue;
    const resolved = resolveSelectableElement(raw, byId);
    if (getActiveGroupId(resolved, editingGroupId) !== undefined) {
      return true;
    }
  }
  return false;
}

export const groupAction: ActionDefinition = {
  id: 'group',
  label: 'Group',
  shortcuts: ['Mod+G'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx =>
    ctx.mode === 'edit' &&
    canGroupSelection(ctx.getElements(), ctx.getSelection(), ctx.getEditingGroupId()),
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    const editingGroupId = ctx.getEditingGroupId();
    const selectedIds = ctx.getSelection();
    if (!canGroupSelection(ctx.getElements(), selectedIds, editingGroupId)) return;

    const newGroupId = ctx.nextId();
    ctx.commit(
      scene => ({
        ...scene,
        elements: groupElements(scene.elements, selectedIds, newGroupId, { editingGroupId })
      }),
      'Group'
    );
    const groupedIds = ctx
      .getElements()
      .filter(el => !isBoundLabelElement(el) && (el.groupIds ?? []).includes(newGroupId))
      .map(el => el.id);
    if (groupedIds.length > 0) {
      ctx.setSelection(groupedIds);
    }
  }
};

export const ungroupAction: ActionDefinition = {
  id: 'ungroup',
  label: 'Ungroup',
  shortcuts: ['Mod+Shift+G'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx =>
    ctx.mode === 'edit' &&
    canUngroupSelection(ctx.getElements(), ctx.getSelection(), ctx.getEditingGroupId()),
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    const editingGroupId = ctx.getEditingGroupId();
    const selectedIds = ctx.getSelection();
    if (!canUngroupSelection(ctx.getElements(), selectedIds, editingGroupId)) return;

    ctx.commit(
      scene => ({
        ...scene,
        elements: ungroupElements(scene.elements, selectedIds, { editingGroupId })
      }),
      'Ungroup'
    );
    ctx.setSelection(expandSelectionToGroups(ctx.getElements(), selectedIds, editingGroupId));
  }
};
