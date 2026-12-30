import {
  DEFAULT_PASTE_OFFSET,
  remapAndOffsetElements
} from '@ext/whiteboard/renderer/core/clipboardData';
import { roundElementCoords } from '@ext/whiteboard/renderer/core/sceneHelpers';
import { collectSelectionWithLabels } from './clipboard';
import type { ActionDefinition } from './types';

export const duplicateAction: ActionDefinition = {
  id: 'duplicate',
  label: 'Duplicate',
  shortcuts: ['Mod+D'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.getSelection().length > 0,
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    const selectedIds = ctx.getSelection();
    if (selectedIds.length === 0) return;

    const toClone = collectSelectionWithLabels(ctx.getElements(), selectedIds);
    if (toClone.length === 0) return;

    const remapped = remapAndOffsetElements(toClone, {
      nextId: ctx.nextId,
      nextSeed: ctx.nextSeed,
      offset: DEFAULT_PASTE_OFFSET
    });
    const rounded = remapped.elements.map(el => roundElementCoords(el));

    const isDuplicated = ctx.commit(
      scene => ({
        ...scene,
        elements: [...scene.elements, ...rounded]
      }),
      'Duplicate'
    );
    if (!isDuplicated) return;
    if (ctx.getEditingGroupId() !== undefined) {
      ctx.setEditingGroupId(undefined);
    }
    ctx.setSelection(remapped.primaryIds);
  }
};
