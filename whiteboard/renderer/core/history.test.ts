import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type RectangleElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { createWhiteboardHistory } from './history';

function makeRect(id: string, x = 0, y = 0): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x,
    y,
    width: 40,
    height: 30,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  };
}

function makeScene(elements: RectangleElement[]): WhiteboardScene {
  return {
    type: WHITEBOARD_SCENE_TYPE,
    version: WHITEBOARD_FORMAT_VERSION,
    elements
  };
}

describe('createWhiteboardHistory', () => {
  it('undoes and redoes element updates, deletions and exact layer order changes', () => {
    const history = createWhiteboardHistory();
    const a = makeRect('a', 0, 0);
    const b = makeRect('b', 100, 0);
    const c = makeRect('c', 200, 0);

    const s0 = makeScene([a, b, c]);
    // Move b
    const bMoved = { ...b, x: 150 };
    const s1 = makeScene([a, bMoved, c]);
    expect(history.push(s0, s1, 'move')).toBe(true);

    // Delete b (middle element)
    const s2 = makeScene([a, c]);
    expect(history.push(s1, s2, 'delete')).toBe(true);

    // Reorder [a, c] -> [c, a]
    const s3 = makeScene([c, a]);
    expect(history.push(s2, s3, 'reorder')).toBe(true);

    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);

    const undoReorder = history.undo(s3)!;
    expect(undoReorder.elements.map(e => e.id)).toEqual(['a', 'c']);

    const undoDelete = history.undo(undoReorder)!;
    expect(undoDelete.elements.map(e => e.id)).toEqual(['a', 'b', 'c']);
    expect(undoDelete.elements[1]).toEqual(bMoved);

    const undoMove = history.undo(undoDelete)!;
    expect(undoMove.elements[1]).toEqual(b);
    expect(history.canUndo()).toBe(false);

    const redoMove = history.redo(undoMove)!;
    expect(redoMove.elements[1]).toEqual(bMoved);
    const redoDelete = history.redo(redoMove)!;
    expect(redoDelete.elements.map(e => e.id)).toEqual(['a', 'c']);
    const redoReorder = history.redo(redoDelete)!;
    expect(redoReorder.elements.map(e => e.id)).toEqual(['c', 'a']);
  });

  it('ignores no-op transitions and enforces bounded capacity', () => {
    const history = createWhiteboardHistory({ maxBytes: 0, minEntries: 2 });
    const a = makeRect('a', 0, 0);
    const s0 = makeScene([a]);
    expect(history.push(s0, makeScene([a]))).toBe(false);

    const s1 = makeScene([{ ...a, x: 10 }]);
    const s2 = makeScene([{ ...a, x: 20 }]);
    const s3 = makeScene([{ ...a, x: 30 }]);

    history.push(s0, s1);
    history.push(s1, s2);
    history.push(s2, s3);

    expect(history.getUndoDepth()).toBe(2);
    const u1 = history.undo(s3)!;
    expect(u1.elements[0].x).toBe(20);
    const u2 = history.undo(u1)!;
    expect(u2.elements[0].x).toBe(10);
    expect(history.canUndo()).toBe(false);
  });

  it('clears redo stack on new commit and clears all entries on clear()', () => {
    const history = createWhiteboardHistory();
    const s0 = makeScene([]);
    const s1 = makeScene([makeRect('a')]);
    const s2 = makeScene([makeRect('a'), makeRect('b')]);

    history.push(s0, s1);
    const undone = history.undo(s1)!;
    expect(history.canRedo()).toBe(true);

    history.push(undone, s2);
    expect(history.canRedo()).toBe(false);

    history.clear();
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
  });

  it('ignores structurally identical cloned updates and preserves custom scene fields safely', () => {
    const history = createWhiteboardHistory();
    const s0 = {
      ...makeScene([makeRect('a', 10, 20)]),
      appState: { gridSize: 10 }
    } as unknown as ReturnType<typeof makeScene>;

    // Cloned element with identical field values must be treated as a no-op
    const cloned = {
      ...s0,
      elements: [makeRect('a', 10, 20)],
      appState: { gridSize: 10 }
    } as unknown as ReturnType<typeof makeScene>;
    expect(history.push(s0, cloned)).toBe(false);
    expect(history.canUndo()).toBe(false);

    // Custom scene field round-trips through undo/redo
    const s1 = {
      ...s0,
      appState: { gridSize: 20 }
    } as unknown as ReturnType<typeof makeScene>;
    expect(history.push(s0, s1)).toBe(true);
    const undone = history.undo(s1);
    expect((undone as unknown as { appState?: { gridSize: number } }).appState).toEqual({
      gridSize: 10
    });
    const redone = history.redo(undone!);
    expect((redone as unknown as { appState?: { gridSize: number } }).appState).toEqual({
      gridSize: 20
    });
  });

  it('takes back 1,000 edits of one element', () => {
    const history = createWhiteboardHistory();
    let scene = makeScene([makeRect('a', 0), makeRect('b')]);
    for (let x = 1; x <= 1000; x += 1) {
      const next = makeScene([makeRect('a', x), scene.elements[1] as RectangleElement]);
      history.push(scene, next);
      scene = next;
    }
    expect(history.getUndoDepth()).toBe(1000);
    while (history.canUndo()) scene = history.undo(scene)!;
    expect(scene.elements[0].x).toBe(0);
  });

  it('counts what an entry holds, and gives it back on undo', () => {
    const roomForTwo = 2 * (300 + 300) + 100;
    const history = createWhiteboardHistory({ maxBytes: roomForTwo, minEntries: 1 });
    const scenes = [0, 1, 2, 3].map(x => makeScene([makeRect('a', x)]));
    const push = (from: number) => history.push(scenes[from], scenes[from + 1]);
    push(0);
    push(1);
    expect(history.getUndoDepth()).toBe(2);
    history.undo(scenes[2]);
    push(1);
    expect(history.getUndoDepth()).toBe(2);
    push(2);
    expect(history.getUndoDepth()).toBe(2);

    const everything = Array.from({ length: 50 }, (_, i) => makeRect(`r${i}`));
    history.push(scenes[3], makeScene(everything));
    expect(history.getUndoDepth()).toBe(1);
  });
});
