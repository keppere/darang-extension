import { isBaseElement, isBoundLabelElement } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ActionDefinition } from './types';

export const selectAllAction: ActionDefinition = {
  id: 'select-all',
  label: 'Select All',
  shortcuts: ['Mod+A'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.getElements().length > 0,
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    if (ctx.getEditingGroupId() !== undefined) {
      ctx.setEditingGroupId(undefined);
    }
    const ids = ctx
      .getElements()
      .filter(el => {
        if (!isBaseElement(el) || isBoundLabelElement(el)) return false;
        return !ctx.getElementDefinition || ctx.getElementDefinition(el.type) !== undefined;
      })
      .map(el => el.id);
    ctx.setSelection(ids);
  }
};
