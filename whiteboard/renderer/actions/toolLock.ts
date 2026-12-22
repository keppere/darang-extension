import type { ActionDefinition } from './types';

export const toolLockAction: ActionDefinition = {
  id: 'tool-lock',
  label: 'Lock Tool',
  shortcuts: ['q'],
  surfaces: ['toolbar'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit',
  isChecked: ctx => ctx.isToolLocked(),
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    ctx.setToolLocked(!ctx.isToolLocked());
  }
};
