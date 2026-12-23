import type { ActionDefinition } from './types';

export const redoAction: ActionDefinition = {
  id: 'redo',
  label: 'Redo',
  shortcuts: ['Mod+Shift+Z', 'Ctrl+Y'],
  surfaces: ['toolbar', 'contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.canRedo(),
  run: ctx => {
    if (ctx.mode === 'edit') {
      ctx.redo();
    }
  }
};
