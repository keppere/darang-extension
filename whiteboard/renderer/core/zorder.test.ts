import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type RectangleElement,
  type TextElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { reorderElements, reorderScene } from './zorder';

function makeRect(id: string, groupIds: string[] = []): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    seed: 1,
    groupIds,
    style: DEFAULT_ELEMENT_STYLE
  };
}

function makeLabel(id: string, containerId: string): TextElement {
  return {
    id,
    type: 'text',
    x: 10,
    y: 10,
    width: 80,
    height: 20,
    angle: 0,
    seed: 2,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    text: 'Label',
    font: 'normal',
    fontSize: 16,
    lineHeight: 1.25,
    align: 'center',
    verticalAlign: 'middle',
    autoResize: false,
    containerId
  };
}

describe('zorder', () => {
  it('supports forward, backward, front and back for multi-selection', () => {
    const elements = [makeRect('a'), makeRect('b'), makeRect('c'), makeRect('d'), makeRect('e')];

    expect(reorderElements(elements, ['b', 'd'], 'forward').map(e => e.id)).toEqual([
      'a',
      'c',
      'b',
      'e',
      'd'
    ]);
    expect(reorderElements(elements, ['b', 'd'], 'backward').map(e => e.id)).toEqual([
      'b',
      'a',
      'd',
      'c',
      'e'
    ]);
    expect(reorderElements(elements, ['b', 'd'], 'front').map(e => e.id)).toEqual([
      'a',
      'c',
      'e',
      'b',
      'd'
    ]);
    expect(reorderElements(elements, ['b', 'd'], 'back').map(e => e.id)).toEqual([
      'b',
      'd',
      'a',
      'c',
      'e'
    ]);
  });

  it('keeps container labels directly above their containers and keeps groups together', () => {
    const r1 = makeRect('r1');
    const l1 = makeLabel('l1', 'r1');
    const gA = makeRect('ga', ['g1']);
    const gALabel = makeLabel('gal', 'ga');
    const gB = makeRect('gb', ['g1']);
    const r2 = makeRect('r2');

    const initial = [r1, l1, gA, gALabel, gB, r2];

    // Moving r1 forward jumps OVER the whole unselected group g1 as one unit, carrying l1
    const r1Forward = reorderElements(initial, ['r1'], 'forward');
    expect(r1Forward.map(e => e.id)).toEqual(['ga', 'gal', 'gb', 'r1', 'l1', 'r2']);

    // Moving group g1 forward (selecting only one member or all) moves the whole group + label
    const g1Forward = reorderElements(initial, ['ga'], 'forward');
    expect(g1Forward.map(e => e.id)).toEqual(['r1', 'l1', 'r2', 'ga', 'gal', 'gb']);

    // Moving group g1 to back keeps r1 + l1 together
    const g1Back = reorderElements(initial, ['ga', 'gb'], 'back');
    expect(g1Back.map(e => e.id)).toEqual(['ga', 'gal', 'gb', 'r1', 'l1', 'r2']);
  });

  it('reorders inside editingGroupId without splitting the outer group', () => {
    const x = makeRect('x');
    const a = makeRect('a', ['g1']);
    const b = makeRect('b', ['g1']);
    const c = makeRect('c', ['g1']);
    const y = makeRect('y');

    const elements = [x, a, b, c, y];
    expect(
      reorderElements(elements, ['a'], 'front', { editingGroupId: 'g1' }).map(e => e.id)
    ).toEqual(['x', 'b', 'c', 'a', 'y']);

    // Already at front inside g1 -> cannot escape past y
    const atEnd = [x, b, c, a, y];
    expect(
      reorderElements(atEnd, ['a'], 'forward', { editingGroupId: 'g1' }).map(e => e.id)
    ).toEqual(['x', 'b', 'c', 'a', 'y']);

    // Selecting a bound label id inside editingGroupId resolves to its container unit
    const lA = makeLabel('la', 'a');
    const groupedWithLabel = [x, a, lA, b, y];
    expect(
      reorderElements(groupedWithLabel, ['la'], 'forward', { editingGroupId: 'g1' }).map(e => e.id)
    ).toEqual(['x', 'b', 'a', 'la', 'y']);
  });

  it('preserves elements when malformed nested labels target another bound label', () => {
    const r1 = makeRect('r1');
    const l1 = makeLabel('l1', 'r1');
    const l2 = makeLabel('l2', 'l1');

    const res = reorderElements([r1, l1, l2, makeRect('r2')], ['r1'], 'forward');
    expect(res.map(e => e.id)).toEqual(['l2', 'r1', 'l1', 'r2']);
  });

  it('returns the exact same scene reference when reorder is a no-op', () => {
    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [makeRect('a'), makeRect('b')]
    };
    expect(reorderScene(scene, ['b'], 'front')).toBe(scene);
    expect(reorderScene(scene, ['a'], 'back')).toBe(scene);
    expect(reorderScene(scene, [], 'forward')).toBe(scene);
  });
});
