import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import { createReconciler } from '@ext/whiteboard/renderer/core/reconcile';
import { replaceElementsInScene } from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createContextElementLookup } from '../helpers';

/**
 * What a resize looks like before it is let go: the element, and all that follows it, which are its label and the arrows
 * bound to it. The commit lays them out with the same reconciler, so nothing jumps at the end.
 */
export function createResizeDrafts(
  ctx: EditorContext,
  fallbackElements: ElementRegistry
): (resized: WhiteboardElement) => Map<string, WhiteboardElement> {
  const scene = ctx.getScene();
  const before = new Map(scene.elements.map(element => [element.id, element]));
  const reconcile = createReconciler({
    elements: createContextElementLookup(ctx, fallbackElements),
    env: { measureText: ctx.measureText }
  });
  return resized => {
    const next = reconcile(scene, replaceElementsInScene(scene, new Map([[resized.id, resized]])));
    return new Map(
      next.elements
        .filter(element => element !== before.get(element.id))
        .map(element => [element.id, element])
    );
  };
}
