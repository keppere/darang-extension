import { reorderScene, type ZOrderOperation } from '@ext/whiteboard/renderer/core/zorder';
import type { ActionDefinition } from './types';

interface ZOrderSpec {
  readonly id: string;
  readonly label: string;
  readonly shortcut: string;
  readonly operation: ZOrderOperation;
}

const ZORDER_SPECS: readonly ZOrderSpec[] = [
  { id: 'bring-to-front', label: 'Bring to Front', shortcut: 'Mod+Shift+]', operation: 'front' },
  { id: 'bring-forward', label: 'Bring Forward', shortcut: 'Mod+]', operation: 'forward' },
  { id: 'send-backward', label: 'Send Backward', shortcut: 'Mod+[', operation: 'backward' },
  { id: 'send-to-back', label: 'Send to Back', shortcut: 'Mod+Shift+[', operation: 'back' }
];

function createZOrderAction(spec: ZOrderSpec): ActionDefinition {
  return {
    id: spec.id,
    label: spec.label,
    shortcuts: [spec.shortcut],
    surfaces: ['contextMenu'],
    allowInViewMode: false,
    isEnabled: ctx => {
      if (ctx.mode !== 'edit' || ctx.getSelection().length === 0) return false;
      const scene = ctx.getScene();
      return (
        reorderScene(scene, ctx.getSelection(), spec.operation, {
          editingGroupId: ctx.getEditingGroupId()
        }) !== scene
      );
    },
    run: ctx => {
      if (ctx.mode !== 'edit' || ctx.getSelection().length === 0) return;
      ctx.commit(
        scene =>
          reorderScene(scene, ctx.getSelection(), spec.operation, {
            editingGroupId: ctx.getEditingGroupId()
          }),
        spec.label
      );
    }
  };
}

export const [
  bringToFrontAction,
  bringForwardAction,
  sendBackwardAction,
  sendToBackAction
]: readonly ActionDefinition[] = ZORDER_SPECS.map(createZOrderAction);

export const zorderActions: readonly ActionDefinition[] = [
  bringToFrontAction,
  bringForwardAction,
  sendBackwardAction,
  sendToBackAction
];
