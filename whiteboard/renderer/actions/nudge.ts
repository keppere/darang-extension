import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import {
  collectBoundLabelElements,
  replaceElementsInScene,
  translateElement,
  unbindArrowIfTargetsNotMoved
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ActionDefinition } from './types';

interface NudgeSpec {
  readonly id: string;
  readonly label: string;
  readonly shortcut: string;
  readonly dx: number;
  readonly dy: number;
}

const NUDGE_SPECS: readonly NudgeSpec[] = [
  { id: 'nudge-left', label: 'Nudge Left', shortcut: 'ArrowLeft', dx: -1, dy: 0 },
  { id: 'nudge-right', label: 'Nudge Right', shortcut: 'ArrowRight', dx: 1, dy: 0 },
  { id: 'nudge-up', label: 'Nudge Up', shortcut: 'ArrowUp', dx: 0, dy: -1 },
  { id: 'nudge-down', label: 'Nudge Down', shortcut: 'ArrowDown', dx: 0, dy: 1 },
  {
    id: 'nudge-left-large',
    label: 'Nudge Left 10px',
    shortcut: 'Shift+ArrowLeft',
    dx: -10,
    dy: 0
  },
  {
    id: 'nudge-right-large',
    label: 'Nudge Right 10px',
    shortcut: 'Shift+ArrowRight',
    dx: 10,
    dy: 0
  },
  { id: 'nudge-up-large', label: 'Nudge Up 10px', shortcut: 'Shift+ArrowUp', dx: 0, dy: -10 },
  { id: 'nudge-down-large', label: 'Nudge Down 10px', shortcut: 'Shift+ArrowDown', dx: 0, dy: 10 }
];

function createNudgeAction(spec: NudgeSpec): ActionDefinition {
  return {
    id: spec.id,
    label: spec.label,
    shortcuts: [spec.shortcut],
    surfaces: ['shortcut'],
    allowInViewMode: false,
    isEnabled: ctx => ctx.mode === 'edit' && ctx.getSelection().length > 0,
    run: ctx => {
      if (ctx.mode !== 'edit') return;
      const targetIds = new Set(ctx.getSelection());
      if (targetIds.size === 0) return;
      const boundLabels = collectBoundLabelElements(ctx.getElements(), targetIds);
      for (const label of boundLabels) {
        targetIds.add(label.id);
      }

      ctx.commit(scene => {
        const updates = new Map<string, WhiteboardElement>();
        for (const el of scene.elements) {
          if (targetIds.has(el.id)) {
            const moved = translateElement(el, spec.dx, spec.dy, true);
            updates.set(el.id, unbindArrowIfTargetsNotMoved(moved, targetIds));
          }
        }
        return replaceElementsInScene(scene, updates);
      }, spec.label);
    }
  };
}

export const nudgeActions: readonly ActionDefinition[] = NUDGE_SPECS.map(createNudgeAction);
