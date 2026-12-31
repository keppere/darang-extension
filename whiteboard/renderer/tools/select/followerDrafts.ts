import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import { createReconciler } from '@ext/whiteboard/renderer/core/reconcile';
import {
  isBoundLabelElement,
  replaceElementsInScene
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createContextElementLookup, isArrowWithBindings } from '../helpers';

/** The shapes that an arrow is bound to. */
function boundTo(element: WhiteboardElement): string[] {
  if (!isArrowWithBindings(element)) return [];
  return [element.startBinding?.elementId, element.endBinding?.elementId].filter(
    id => id !== undefined
  );
}

/**
 * What a gesture looks like before it is let go: the elements that it changes, and all that follows them, which are their
 * labels, the arrows bound to them and the labels of those. The commit lays them out with the same reconciler, so nothing
 * jumps at the end. Only these are laid out, since this runs at every step of the pointer, also on a large board.
 */
export function createFollowerDrafts(
  ctx: EditorContext,
  fallbackElements: ElementRegistry
): (changed: readonly WhiteboardElement[]) => Map<string, WhiteboardElement> {
  const reconcile = createReconciler({
    elements: createContextElementLookup(ctx, fallbackElements),
    env: { measureText: ctx.measureText }
  });
  return changed => {
    const scene = ctx.getScene();
    const updates = new Map(changed.map(element => [element.id, element]));
    const current = (element: WhiteboardElement) => updates.get(element.id) ?? element;

    const following = new Set(updates.keys());
    /** Where the other ends of the arrows are: needed for the layout, and not part of the result. */
    const targets = new Set<string>();
    for (const element of scene.elements) {
      const ends = boundTo(current(element));
      if (!updates.has(element.id) && !ends.some(id => updates.has(id))) continue;
      following.add(element.id);
      ends.forEach(id => targets.add(id));
    }
    for (const element of scene.elements) {
      if (isBoundLabelElement(element) && following.has(element.containerId)) {
        following.add(element.id);
      }
    }

    const before = {
      ...scene,
      elements: scene.elements.filter(({ id }) => following.has(id) || targets.has(id))
    };
    const known = new Set(before.elements);
    const after = reconcile(before, replaceElementsInScene(before, updates));
    return new Map(
      after.elements
        .filter(element => following.has(element.id) && !known.has(element))
        .map(element => [element.id, element])
    );
  };
}
