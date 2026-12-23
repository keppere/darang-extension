import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type RectangleElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createWhiteboardSession } from './session';

function makeRect(id: string, x = 0): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x,
    y: 0,
    width: 50,
    height: 40,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };
}

describe('createWhiteboardSession', () => {
  it('runs reconcile inside the same history entry and tracks dirty revisions', () => {
    const reconcile = vi.fn((_prev: WhiteboardScene, next: WhiteboardScene): WhiteboardScene => ({
      ...next,
      elements: next.elements.map(el => ({ ...el, x: el.x + 1 }))
    }));
    const elements = createElementRegistry();
    const session = createWhiteboardSession({ elements, reconcile });

    expect(session.elements).toBe(elements);
    expect(session.getDirtyRevision()).toBe(0);
    expect(session.isDirty()).toBe(false);

    const dirtyEvents: number[] = [];
    const changes: string[] = [];
    session.subscribe(c => changes.push(c.kind));
    session.subscribeDirty(rev => dirtyEvents.push(rev));

    const committed = session.commit(scene => ({
      ...scene,
      elements: [makeRect('r1', 10)]
    }));
    expect(committed).toBe(true);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(session.getElements()[0].x).toBe(11);
    expect(session.getDirtyRevision()).toBe(1);
    expect(session.isDirty()).toBe(true);
    expect(dirtyEvents).toEqual([1]);

    // Undo restores pre-commit scene cleanly in one step
    expect(session.undo()).toBe(true);
    expect(session.getElements()).toEqual([]);
    expect(session.getDirtyRevision()).toBe(2);

    // Redo restores the reconciled state without re-running reconcile
    expect(session.redo()).toBe(true);
    expect(session.getElements()[0].x).toBe(11);
    expect(reconcile).toHaveBeenCalledTimes(1);

    session.markSaved(3);
    expect(session.isDirty()).toBe(false);
    expect(changes).toEqual(['commit', 'undo', 'redo']);
  });

  it('resets history and marks clean on replaceScene for incoming remote content', () => {
    const session = createWhiteboardSession();
    session.commit(scene => ({ ...scene, elements: [makeRect('r1')] }));
    expect(session.canUndo()).toBe(true);
    expect(session.isDirty()).toBe(true);

    const dirtyListener = vi.fn();
    session.subscribeDirty(dirtyListener);

    const remote: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [makeRect('remote-1', 40)]
    };
    session.replaceScene(remote);

    expect(session.getElements()).toEqual([makeRect('remote-1', 40)]);
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);
    expect(session.isDirty()).toBe(false);
    expect(dirtyListener).not.toHaveBeenCalled();
  });

  it('blocks commits and undo/redo when readOnly or higher format version', () => {
    const session = createWhiteboardSession({ readOnly: true });
    expect(session.isReadOnly()).toBe(true);
    expect(session.commit(s => ({ ...s, elements: [makeRect('r1')] }))).toBe(false);
    expect(session.getElements()).toEqual([]);

    session.setReadOnly(false);
    expect(session.isReadOnly()).toBe(false);

    // Higher format version always enforces read-only
    session.replaceScene({
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION + 1,
      elements: [makeRect('v2')]
    });
    expect(session.isReadOnly()).toBe(true);
    expect(session.commit(s => ({ ...s, elements: [] }))).toBe(false);
  });

  it('notifies viewport changes without marking scene dirty', () => {
    const session = createWhiteboardSession();
    const dirtySpy = vi.fn();
    const changeSpy = vi.fn();
    session.subscribeDirty(dirtySpy);
    session.subscribe(changeSpy);

    session.setViewport({ scrollX: 25, scrollY: -10, zoom: 1.5 });
    expect(session.getViewport()).toEqual({ scrollX: 25, scrollY: -10, zoom: 1.5 });
    expect(session.isDirty()).toBe(false);
    expect(dirtySpy).not.toHaveBeenCalled();
    expect(changeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'viewport', isDirty: false })
    );
  });

  it('registers built-in elements and wires createReconciler by default', () => {
    const session = createWhiteboardSession();
    expect(session.elements.has('rectangle')).toBe(true);
    expect(session.elements.has('arrow')).toBe(true);
    expect(session.elements.has('text')).toBe(true);

    const rectDef = session.elements.get('rectangle')!;
    const arrowDef = session.elements.get('arrow')!;
    const rect = rectDef.createDefault({ id: 'r1', x: 100, y: 100, width: 100, height: 60 });
    const arrow = {
      ...arrowDef.createDefault({
        id: 'a1',
        x: 204,
        y: 130,
        points: [
          [0, 0],
          [80, 0]
        ]
      }),
      startBinding: {
        elementId: 'r1',
        anchor: [1, 0.5] as [number, number],
        mode: 'orbit' as const
      }
    };

    session.commit(s => ({ ...s, elements: [rect, arrow] }));
    session.commit(s => ({
      ...s,
      elements: s.elements.map(el => (el.id === 'r1' ? { ...el, x: 140, y: 120 } : el))
    }));

    const reconciledArrow = session.getElements().find(el => el.id === 'a1');
    expect(reconciledArrow && 'points' in reconciledArrow).toBe(true);
    if (reconciledArrow && 'points' in reconciledArrow) {
      expect(reconciledArrow.x + reconciledArrow.points[0][0]).toBeGreaterThan(230);
      expect(reconciledArrow.y + reconciledArrow.points[0][1]).toBeCloseTo(150, 2);
    }
  });
});
