import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_SCENE_TYPE,
  type RectangleElement,
  type UnknownElement
} from '@ext/whiteboard/shared/format';
import { parseSceneValue } from '@ext/whiteboard/shared/parse';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { createMockMeasureEnv } from './testContext';
import {
  computeArrowPointAtPosition,
  computeContainerLabelLayout,
  computeHorizontalAlignedX,
  computeVerticalAlignedY,
  createTextMeasureEnv,
  getContainerTextBox,
  isBaseElement,
  layoutText,
  wrapText
} from './textLayout';

const fixedCharWidth = (text: string): number => Array.from(text).length * 10;

describe('wrapText and createTextMeasureEnv', () => {
  it('handles empty text and explicit newlines', () => {
    expect(wrapText('', 50, fixedCharWidth)).toEqual([{ text: '', width: 0 }]);
    expect(wrapText('a\r\n\nb\nc', undefined, fixedCharWidth)).toEqual([
      { text: 'a', width: 10 },
      { text: '', width: 0 },
      { text: 'b', width: 10 },
      { text: 'c', width: 10 }
    ]);
  });

  it('wraps words and splits oversized words without corrupting surrogate pairs', () => {
    expect(wrapText('hello world again', 110, fixedCharWidth)).toEqual([
      { text: 'hello world', width: 110 },
      { text: 'again', width: 50 }
    ]);

    expect(wrapText('hi superlongword', 60, fixedCharWidth)).toEqual([
      { text: 'hi', width: 20 },
      { text: 'superl', width: 60 },
      { text: 'ongwor', width: 60 },
      { text: 'd', width: 10 }
    ]);

    expect(wrapText('🚀🔥👍✨', 20, fixedCharWidth)).toEqual([
      { text: '🚀🔥', width: 20 },
      { text: '👍✨', width: 20 }
    ]);
  });

  it('wraps CJK characters and hyphenated tokens cleanly', () => {
    expect(wrapText('你好世界再见', 30, fixedCharWidth)).toEqual([
      { text: '你好世', width: 30 },
      { text: '界再见', width: 30 }
    ]);

    expect(wrapText('Hi 你好世界', 50, fixedCharWidth)).toEqual([
      { text: 'Hi 你好', width: 50 },
      { text: '世界', width: 20 }
    ]);

    expect(wrapText('alpha-beta-gamma', 110, fixedCharWidth)).toEqual([
      { text: 'alpha-beta-', width: 110 },
      { text: 'gamma', width: 50 }
    ]);
  });

  it('terminates safely when maxWidth is smaller than a single character', () => {
    expect(wrapText('ab', 2, fixedCharWidth)).toEqual([
      { text: 'a', width: 10 },
      { text: 'b', width: 10 }
    ]);
  });

  it('builds a working MeasureEnv from width metrics', () => {
    const env = createTextMeasureEnv(
      (text, _font, fontSize) => Array.from(text).length * fontSize * 0.5
    );
    const measured = env.measureText({
      text: 'One Two Three',
      font: 'normal',
      fontSize: 20,
      lineHeight: 1.5,
      maxWidth: 80
    });
    expect(measured.lines.map(l => l.text)).toEqual(['One Two', 'Three']);
    expect(measured.width).toBe(70);
    expect(measured.height).toBe(60);
  });
});

describe('layoutText and alignment', () => {
  it('distinguishes auto width from fixed width and computes horizontal/vertical alignment', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });

    const autoLayout = layoutText(
      {
        text: 'Hello World!',
        font: 'normal',
        fontSize: 20,
        lineHeight: 1.2,
        align: 'center',
        verticalAlign: 'middle',
        box: { x: 100, y: 50, width: 40, height: 100 },
        autoResize: true
      },
      env
    );
    expect(autoLayout.lines).toHaveLength(1);
    expect(autoLayout.width).toBe(120);
    expect(autoLayout.height).toBe(24);
    expect(autoLayout.lines[0].x).toBe(60);
    expect(autoLayout.lines[0].y).toBe(88);

    const fixedLayout = layoutText(
      {
        text: 'Hello World!',
        font: 'normal',
        fontSize: 20,
        lineHeight: 1.2,
        align: 'right',
        verticalAlign: 'bottom',
        box: { x: 10, y: 20, width: 60, height: 100 },
        autoResize: false
      },
      env
    );
    expect(fixedLayout.lines.map(l => l.text)).toEqual(['Hello ', 'World!']);
    expect(fixedLayout.lines[0].x).toBe(10);
    expect(fixedLayout.lines[0].y).toBe(72);
    expect(fixedLayout.lines[1].y).toBe(96);

    expect(computeHorizontalAlignedX({ x: 10, y: 0, width: 100, height: 40 }, 40, 'left')).toBe(10);
    expect(computeHorizontalAlignedX({ x: 10, y: 0, width: 100, height: 40 }, 40, 'center')).toBe(
      40
    );
    expect(computeHorizontalAlignedX({ x: 10, y: 0, width: 100, height: 40 }, 40, 'right')).toBe(
      70
    );
    expect(computeVerticalAlignedY({ x: 0, y: 10, width: 100, height: 80 }, 20, 'top')).toBe(10);
    expect(computeVerticalAlignedY({ x: 0, y: 10, width: 100, height: 80 }, 20, 'middle')).toBe(40);
    expect(computeVerticalAlignedY({ x: 0, y: 10, width: 100, height: 80 }, 20, 'bottom')).toBe(70);
  });

  it('computes label boxes inside containers with custom textBox or fallback padding', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const rect: RectangleElement = {
      id: 'r1',
      type: 'rectangle',
      x: 100,
      y: 200,
      width: 120,
      height: 80,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };

    const fallbackBox = getContainerTextBox(rect);
    expect(fallbackBox).toEqual({ x: 108, y: 208, width: 104, height: 64 });

    const customDef = {
      textBox: (el: RectangleElement) => ({
        x: el.width * 0.25,
        y: el.height * 0.25,
        width: el.width * 0.5,
        height: el.height * 0.5
      })
    } as unknown as ElementDefinition;

    expect(getContainerTextBox(rect, customDef)).toEqual({
      x: 130,
      y: 220,
      width: 60,
      height: 40
    });

    const labelLayout = computeContainerLabelLayout(
      {
        text: 'Hello World!',
        font: 'normal',
        fontSize: 20,
        lineHeight: 1.2,
        verticalAlign: 'middle'
      },
      rect,
      customDef,
      env
    );
    expect(labelLayout.measured.lines).toHaveLength(2);
    expect(labelLayout.bounds).toEqual({
      x: 130,
      y: 216,
      width: 60,
      height: 48
    });
  });

  it('computes points along multi-segment arrows by arc length and handles degenerate points', () => {
    const pts: Array<[number, number]> = [
      [0, 0],
      [100, 0],
      [100, 100]
    ];
    expect(computeArrowPointAtPosition(pts, { x: 10, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
    expect(computeArrowPointAtPosition(pts, { x: 10, y: 20 }, 0.25)).toEqual({ x: 60, y: 20 });
    expect(computeArrowPointAtPosition(pts, { x: 10, y: 20 }, 0.5)).toEqual({ x: 110, y: 20 });
    expect(computeArrowPointAtPosition(pts, { x: 10, y: 20 }, 0.75)).toEqual({ x: 110, y: 70 });
    expect(computeArrowPointAtPosition(pts, { x: 10, y: 20 }, 1)).toEqual({ x: 110, y: 120 });

    expect(
      computeArrowPointAtPosition(
        [
          [5, 5],
          [5, 5]
        ],
        { x: 10, y: 20 },
        0.5
      )
    ).toEqual({
      x: 15,
      y: 25
    });
  });

  it('rejects stripped higher-version UnknownElements even when they reuse a known element type', () => {
    const validRect: RectangleElement = {
      id: 'r1',
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    };
    expect(isBaseElement(validRect)).toBe(true);

    const parsedFuture = parseSceneValue({
      type: WHITEBOARD_SCENE_TYPE,
      version: 99,
      elements: [{ id: 'r-v2', type: 'rectangle', x: 0, y: 0, width: 100, height: 60 }]
    });
    expect(parsedFuture.kind).toBe('readonly');
    if (parsedFuture.kind === 'readonly') {
      expect(isBaseElement(parsedFuture.scene.elements[0])).toBe(false);
    }

    const customUnknown: UnknownElement = {
      id: 'u1',
      type: 'future-shape',
      x: 0,
      y: 0,
      width: 10,
      height: 10
    };
    expect(isBaseElement(customUnknown)).toBe(false);
  });
});
