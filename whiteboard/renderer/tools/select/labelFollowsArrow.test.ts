import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type TextElement,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import { createReconciler } from '@ext/whiteboard/renderer/core/reconcile';
import { elementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements';
import { createSelectTool } from '../select';

registerBuiltInElements(elementRegistry);

const make = (
  type: string,
  id: string,
  box: { x: number; y: number; width: number; height: number }
) => elementRegistry.require(type).createDefault({ id, ...box });

const shape = make('rectangle', 'orders', { x: 300, y: 0, width: 100, height: 60 });
const arrow = {
  ...make('arrow', 'arrow', { x: 0, y: 30, width: 294, height: 0 }),
  points: [
    [0, 0],
    [294, 0]
  ],
  pathType: 'sharp',
  endBinding: { elementId: 'orders', anchor: [0.05, 0.5], mode: 'orbit' }
} as ArrowElement;
const label = {
  ...make('text', 'yes', { x: 130, y: 18, width: 34, height: 25 }),
  text: 'yes',
  containerId: 'arrow',
  labelPosition: 0.5,
  align: 'center',
  verticalAlign: 'middle'
} as TextElement;

/** The board, with the word where the app puts it, and what a drag shows before the mouse is let go. */
function drag(
  selected: string | string[],
  from: { x: number; y: number },
  to: { x: number; y: number },
  elements: WhiteboardElement[] = [shape, arrow, label]
) {
  const empty = createMockEditorContext();
  const env = { measureText: empty.measureText };
  const placed = createReconciler({ elements: elementRegistry, env })(
    { type: WHITEBOARD_SCENE_TYPE, version: WHITEBOARD_FORMAT_VERSION, elements: [] },
    {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements
    }
  );
  const ctx = createMockEditorContext({ scene: placed });
  ctx.setSelection([selected].flat());
  const gesture = createSelectTool({ elements: elementRegistry }).onPointerDown(
    createScenePointerEvent({ point: from }),
    ctx
  );
  gesture?.move(createScenePointerEvent({ point: to }));
  const shown = new Map(ctx.getElements().map(element => [element.id, element]));
  ctx.getDraftElements()?.forEach((element, id) => shown.set(id, element));
  gesture?.up(createScenePointerEvent({ point: to }));
  const committed = createReconciler({ elements: elementRegistry, env })(placed, ctx.getScene());
  return {
    arrow: shown.get('arrow') as ArrowElement,
    label: shown.get('yes') as TextElement,
    shown,
    committed
  };
}

const centerOf = (element: WhiteboardElement) => ({
  x: element.x + element.width / 2,
  y: element.y + element.height / 2
});
/** The middle of the way along the arrow. */
function middleOf({ x, y, points }: ArrowElement) {
  const lengths = points
    .slice(1)
    .map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]));
  let left = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (left <= length) {
      const t = left / length;
      return {
        x: x + points[i][0] + (points[i + 1][0] - points[i][0]) * t,
        y: y + points[i][1] + (points[i + 1][1] - points[i][1]) * t
      };
    }
    left -= length;
  }
  throw new Error('An arrow without points');
}

describe('the word on an arrow, before the mouse is let go', () => {
  it.each([
    ['a shape at the end of the arrow moves', 'orders', { x: 350, y: 0 }, { x: 370, y: 200 }],
    ['the end of the arrow is dragged', 'arrow', { x: 294, y: 30 }, { x: 200, y: 260 }],
    ['the arrow is bent', 'arrow', { x: 147, y: 30 }, { x: 147, y: 160 }]
  ])('stays on it while %s', (_name, selected, from, to) => {
    const drafts = drag(selected, from, to);
    expect(drafts.arrow.points).not.toEqual(arrow.points);
    const middle = middleOf(drafts.arrow);
    expect(centerOf(drafts.label).x).toBeCloseTo(middle.x, 0);
    expect(centerOf(drafts.label).y).toBeCloseTo(middle.y, 0);
  });

  const customers = make('rectangle', 'customers', { x: 0, y: 0, width: 100, height: 60 });
  const between = {
    ...make('arrow', 'arrow', { x: 106, y: 30, width: 188, height: 0 }),
    points: [
      [0, 0],
      [188, 0]
    ],
    pathType: 'sharp',
    startBinding: { elementId: 'customers', anchor: [0.5, 0.5], mode: 'orbit' },
    endBinding: { elementId: 'orders', anchor: [0.5, 0.5], mode: 'orbit' }
  } as ArrowElement;

  it.each([
    ['one shape is dragged past the other', ['customers']],
    ['both shapes are dragged', ['customers', 'orders']]
  ])('shows what is there after the mouse is let go when %s', (_name, selected) => {
    const { shown, committed } = drag(selected, { x: 50, y: 0 }, { x: 750, y: 0 }, [
      customers,
      shape,
      between,
      label
    ]);
    for (const element of committed.elements) {
      expect(centerOf(shown.get(element.id)!).x).toBeCloseTo(centerOf(element).x, 0);
      expect(centerOf(shown.get(element.id)!).y).toBeCloseTo(centerOf(element).y, 0);
    }
  });
});
