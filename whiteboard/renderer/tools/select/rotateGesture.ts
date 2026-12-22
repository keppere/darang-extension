import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { EditorContext, ScenePointerEvent } from '@ext/whiteboard/renderer/core/editorContext';
import { boundsCenter } from '@ext/whiteboard/renderer/core/geometry';
import {
  buildRotatedSelectionElements,
  computeRotationDelta,
  normalizeAngle,
  type RotationFrame
} from '@ext/whiteboard/renderer/core/rotation';
import { replaceElementsInScene } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createContextElementLookup, resolveElementDef } from '../helpers';
import type { Gesture } from '../types';

/** Drag gesture for rotating a single element or multi-selection around its frozen frame centre. */
export function createRotateGesture(
  ctx: EditorContext,
  startFrame: RotationFrame,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture {
  const lookup = createContextElementLookup(ctx, fallbackElements);
  const selected = ctx.getSelectedElements();
  const primaryIds = new Set(selected.map(el => el.id));
  const startElements: readonly WhiteboardElement[] = [...ctx.getElements()];
  const center = boundsCenter(startFrame.bounds);
  const startPointerAngle = Math.atan2(downEvent.point.y - center.y, downEvent.point.x - center.x);

  let singleBoxAngle: number | undefined;
  if (selected.length === 1) {
    const def = resolveElementDef(ctx, selected[0].type, fallbackElements);
    if (def?.capabilities.handles === 'box') {
      singleBoxAngle = selected[0].angle ?? 0;
    }
  }

  let hasMoved = false;
  let latestEvent = downEvent;

  ctx.setRotationFrame?.(startFrame);

  const computeStep = (event: ScenePointerEvent, round: boolean) => {
    const delta = computeRotationDelta({
      center,
      startPointerAngle,
      currentPoint: event.point,
      snap: event.modifiers.shift,
      singleBoxAngle
    });
    const drafts = buildRotatedSelectionElements({
      allElements: startElements,
      primaryIds,
      center,
      delta,
      registry: lookup,
      env: { measureText: ctx.measureText },
      round
    });
    return { delta, drafts };
  };

  const applyDraft = (event: ScenePointerEvent): void => {
    const { delta, drafts } = computeStep(event, false);
    ctx.setDraftElements(drafts);
    ctx.setRotationFrame?.({
      bounds: startFrame.bounds,
      angle: normalizeAngle(startFrame.angle + delta)
    });
  };

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      if (
        !hasMoved &&
        moveEvent.point.x === downEvent.point.x &&
        moveEvent.point.y === downEvent.point.y
      ) {
        return;
      }
      hasMoved = true;
      applyDraft(moveEvent);
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      if (!hasMoved) return;
      applyDraft(latestEvent);
    },
    up(upEvent) {
      ctx.setDraftElements(undefined);
      ctx.setRotationFrame?.(undefined);
      const pointerMoved =
        hasMoved || upEvent.point.x !== downEvent.point.x || upEvent.point.y !== downEvent.point.y;
      if (!pointerMoved) return;

      const { delta, drafts } = computeStep(upEvent, true);
      if (Math.abs(delta) < 1e-12 || drafts.size === 0) return;

      ctx.commit(scene => replaceElementsInScene(scene, drafts), 'Rotate selection');
    },
    cancel() {
      ctx.setDraftElements(undefined);
      ctx.setRotationFrame?.(undefined);
    }
  };
}
