import type { ActionDefinition } from './types';

export const undoAction: ActionDefinition = {
  id: 'undo',
  label: 'Undo',
  shortcuts: ['Mod+Z'],
  surfaces: ['toolbar', 'contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.canUndo(),
  run: ctx => {
    if (ctx.mode === 'edit') {
      ctx.undo();
    }
  }
};
