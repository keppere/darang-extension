import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import { collectBoundLabelElements } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ActionDefinition } from './types';

/** Delete the current selection together with any bound container labels as one history entry. */
export function deleteSelectionFromContext(
  ctx: EditorContext,
  description = 'Delete selection'
): boolean {
  if (ctx.mode !== 'edit') return false;
  const selectedIds = new Set(ctx.getSelection());
  if (selectedIds.size === 0) return false;

  const boundLabels = collectBoundLabelElements(ctx.getElements(), selectedIds);
  for (const label of boundLabels) {
    selectedIds.add(label.id);
  }

  ctx.commit(
    scene => ({
      ...scene,
      elements: scene.elements.filter(el => !selectedIds.has(el.id))
    }),
    description
  );
  ctx.setSelection([]);
  return true;
}

export const deleteAction: ActionDefinition = {
  id: 'delete',
  label: 'Delete',
  shortcuts: ['Delete', 'Backspace'],
  surfaces: ['toolbar', 'contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.getSelection().length > 0,
  run: ctx => {
    deleteSelectionFromContext(ctx);
  }
};
