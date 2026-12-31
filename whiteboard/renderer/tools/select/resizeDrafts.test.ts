import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type TextElement,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import { createMockEditorContext } from '@ext/whiteboard/renderer/core/testContext';
import { elementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements';
import { createResizeDrafts } from './resizeDrafts';

registerBuiltInElements(elementRegistry);

const make = (
  type: string,
  id: string,
  box: { x: number; y: number; width: number; height: number }
) => elementRegistry.require(type).createDefault({ id, ...box });

const box = make('rectangle', 'box', { x: 0, y: 0, width: 100, height: 60 });
const label = {
  ...make('text', 'label', { x: 8, y: 18, width: 84, height: 25 }),
  text: 'Roastery',
  containerId: 'box',
  align: 'center',
  verticalAlign: 'middle',
  autoResize: false
} as TextElement;
const other = make('ellipse', 'other', { x: 400, y: 400, width: 50, height: 50 });

const draftsFor = (elements: WhiteboardElement[], resized: WhiteboardElement) => {
  const ctx = createMockEditorContext({
    scene: { type: WHITEBOARD_SCENE_TYPE, version: WHITEBOARD_FORMAT_VERSION, elements }
  });
  return createResizeDrafts(ctx, elementRegistry)(resized);
};

describe('createResizeDrafts', () => {
  it('moves the label with the shape while it is resized', () => {
    const drafts = draftsFor([box, label, other], { ...box, width: 100, height: 260 });
    const moved = drafts.get('label')!;
    expect(moved.y + moved.height / 2).toBeCloseTo(130, 0);
  });

  it('keeps a bound arrow at the edge of the shape while it is resized', () => {
    const arrow = {
      ...make('arrow', 'arrow', { x: 106, y: 30, width: 194, height: 0 }),
      points: [
        [0, 0],
        [194, 0]
      ],
      startBinding: { elementId: 'box', anchor: [0.95, 0.5], mode: 'orbit' }
    } as ArrowElement;
    const drafts = draftsFor([box, arrow, other], { ...box, width: 200 });
    expect(drafts.get('arrow')!.x).toBeGreaterThanOrEqual(200);
  });

  it('leaves out what does not follow', () => {
    const drafts = draftsFor([box, label, other], { ...box, width: 100, height: 260 });
    expect([...drafts.keys()].sort()).toEqual(['box', 'label']);
  });
});
