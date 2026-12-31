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
import { createFollowerDrafts } from './followerDrafts';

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
  return createFollowerDrafts(ctx, elementRegistry)([resized]);
};

describe('createFollowerDrafts', () => {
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

  it('leaves an element alone that does not follow, also when its layout is out of date', () => {
    const farLabel = { ...label, id: 'far', containerId: 'other', x: 0, y: 0 } as TextElement;
    const drafts = draftsFor([box, label, other, farLabel], { ...box, x: 20 });
    expect([...drafts.keys()].sort()).toEqual(['box', 'label']);
  });

  it('lays out the board as it is now, not as it was at the start of the gesture', () => {
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [box, label]
      }
    });
    const draftsOf = createFollowerDrafts(ctx, elementRegistry);
    ctx.commit(scene => ({
      ...scene,
      elements: scene.elements.map(element =>
        element.id === 'label' ? ({ ...element, text: 'Cafe' } as TextElement) : element
      )
    }));
    expect(draftsOf([{ ...box, x: 200 }]).get('label')).toMatchObject({ text: 'Cafe' });
  });
});
