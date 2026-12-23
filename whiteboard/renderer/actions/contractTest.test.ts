import { describeActionContract } from './contractTest';
import type { ActionDefinition } from './types';

const stubUndoAction: ActionDefinition = {
  id: 'stub-undo',
  label: 'Undo',
  shortcuts: ['Mod+Z'],
  surfaces: ['toolbar', 'contextMenu'],
  isEnabled: ctx => ctx.mode === 'edit' && ctx.canUndo(),
  run: ctx => ctx.undo()
};

const stubZoomResetAction: ActionDefinition = {
  id: 'stub-zoom-reset',
  label: 'Reset Zoom',
  shortcuts: ['Mod+0'],
  surfaces: ['toolbar'],
  allowInViewMode: true,
  isEnabled: ctx => ctx.allowNavigation,
  isChecked: ctx => ctx.getViewport().zoom === 1,
  run: ctx => ctx.setViewport({ ...ctx.getViewport(), zoom: 1 })
};

describeActionContract(stubUndoAction);
describeActionContract(stubZoomResetAction);
