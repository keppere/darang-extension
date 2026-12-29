import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  type ArrowElement,
  type RectangleElement,
  type TextElement,
  type UnknownElement
} from '@ext/whiteboard/shared/format';
import {
  WHITEBOARD_CLIPBOARD_TYPE,
  createTextInputFromPlainText,
  parseClipboardText,
  remapAndOffsetElements,
  serializeClipboardSelection
} from './clipboardData';
import { createMockMeasureEnv } from './testContext';

function makeRect(id: string, x: number, y: number, groupIds: string[] = []): RectangleElement {
  return {
    id,
    type: 'rectangle',
    x,
    y,
    width: 100,
    height: 60,
    angle: 0,
    seed: 10,
    groupIds,
    style: DEFAULT_ELEMENT_STYLE
  };
}

function makeLabel(id: string, containerId: string, x: number, y: number): TextElement {
  return {
    id,
    type: 'text',
    x,
    y,
    width: 80,
    height: 20,
    angle: 0,
    seed: 11,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE,
    text: 'Service',
    font: 'normal',
    fontSize: 16,
    lineHeight: 1.25,
    align: 'center',
    verticalAlign: 'middle',
    autoResize: false,
    containerId
  };
}

describe('clipboardData serialization and untrusted parsing', () => {
  it('serialises selected elements together with their labels in layer order', () => {
    const r1 = makeRect('r1', 10, 20, ['g1']);
    const l1 = makeLabel('l1', 'r1', 20, 40);
    const r2 = makeRect('r2', 200, 20);
    const l2 = makeLabel('l2', 'r2', 210, 40);

    const payloadText = serializeClipboardSelection([r1, l1, r2, l2], ['r1']);
    const parsedJson = JSON.parse(payloadText) as {
      type: string;
      version: number;
      elements: Array<{ id: string }>;
    };
    expect(parsedJson.type).toBe(WHITEBOARD_CLIPBOARD_TYPE);
    expect(parsedJson.version).toBe(WHITEBOARD_FORMAT_VERSION);
    expect(parsedJson.elements.map(e => e.id)).toEqual(['r1', 'l1']);

    const parsed = parseClipboardText(payloadText);
    expect(parsed.kind).toBe('elements');
    if (parsed.kind === 'elements') {
      expect(parsed.elements).toEqual([r1, l1]);
    }
  });

  it('sanitises prototype keys, preserves unknown fields/types and rejects invalid or higher-version payloads', () => {
    const r1 = makeRect('r1', 0, 0);
    // Explicit raw JSON with __proto__ key and an unknown element inside string
    const rawWithProto = `{
      "type": "${WHITEBOARD_CLIPBOARD_TYPE}",
      "version": 1,
      "elements": [{
        "id": "r1",
        "type": "rectangle",
        "x": 0, "y": 0, "width": 100, "height": 60,
        "angle": 0, "seed": 1, "groupIds": [],
        "style": {
          "stroke": "default", "fill": "transparent", "fillStyle": "hachure",
          "strokeWidth": 2, "strokeStyle": "solid", "roughness": 1, "corners": "round"
        },
        "__proto__": { "polluted": true },
        "constructor": "drop",
        "prototype": "drop",
        "custom": { "ok": true, "prototype": "drop" }
      }, {
        "id": "u1",
        "type": "future-note",
        "x": 50,
        "y": 50,
        "width": 100,
        "height": 100
      }]
    }`;

    const parsedSafe = parseClipboardText(rawWithProto);
    expect(parsedSafe.kind).toBe('elements');
    if (parsedSafe.kind === 'elements') {
      const el = parsedSafe.elements[0] as unknown as Record<string, unknown>;
      expect(Object.hasOwn(el, '__proto__')).toBe(false);
      expect(Object.hasOwn(el, 'constructor')).toBe(false);
      expect(Object.hasOwn(el, 'prototype')).toBe(false);
      expect(el.custom).toEqual({ ok: true });
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      const preservedUnknown: UnknownElement = {
        id: 'u1',
        type: 'future-note',
        x: 50,
        y: 50,
        width: 100,
        height: 100
      };
      expect(parsedSafe.elements[1]).toEqual(preservedUnknown);
    }

    // Higher-version (readonly) clipboard and scene payloads are rejected rather than pasted into v1
    const futureClipboard = JSON.stringify({
      type: WHITEBOARD_CLIPBOARD_TYPE,
      version: WHITEBOARD_FORMAT_VERSION + 1,
      elements: [
        {
          id: 'r-future',
          type: 'rectangle',
          x: 0,
          y: 0,
          width: 100,
          height: 60
        }
      ]
    });
    expect(parseClipboardText(futureClipboard).kind).toBe('error');

    const futureScene = JSON.stringify({
      type: 'darang-whiteboard',
      version: WHITEBOARD_FORMAT_VERSION + 1,
      elements: [r1]
    });
    expect(parseClipboardText(futureScene).kind).toBe('error');

    // Invalid Darang marker payload fails closed with error
    const invalidPayload = JSON.stringify({
      type: WHITEBOARD_CLIPBOARD_TYPE,
      version: 1,
      elements: [{ ...r1, x: 'not-a-number' }]
    });
    expect(parseClipboardText(invalidPayload).kind).toBe('error');

    // Non-Darang JSON or arbitrary strings parse as plain text
    expect(parseClipboardText('')).toEqual({ kind: 'empty' });
    expect(parseClipboardText('hello world')).toEqual({ kind: 'text', text: 'hello world' });
    expect(parseClipboardText('{"foo":"bar"}')).toEqual({
      kind: 'text',
      text: '{"foo":"bar"}'
    });
  });

  it('remaps ids, groupIds, containerIds and internal bindings while dropping external bindings', () => {
    const r1 = makeRect('r1', 10, 20, ['g1', 'g2']);
    const r2 = makeRect('r2', 200, 20, ['g1', 'g2']);
    const l1 = makeLabel('l1', 'r1', 20, 40);
    const orphanLabel = makeLabel('l-orphan', 'r-outside', 10, 10);
    const arrow: ArrowElement = {
      id: 'a1',
      type: 'arrow',
      x: 110,
      y: 50,
      width: 90,
      height: 0,
      angle: 0,
      seed: 12,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE,
      points: [
        [0, 0],
        [90, 0]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
      endBinding: { elementId: 'r-outside', anchor: [0, 0.5], mode: 'orbit' },
      startHead: 'none',
      endHead: 'arrow'
    };

    let idCounter = 1;
    let seedCounter = 500;
    const result = remapAndOffsetElements([r1, l1, r2, arrow, orphanLabel], {
      nextId: () => `new-${idCounter++}`,
      nextSeed: () => seedCounter++,
      offset: { x: 30, y: 40 }
    });

    const [pR1, pL1, pR2, pArrow, pOrphan] = result.elements;
    expect(pR1.id).not.toBe('r1');
    expect(pR1.x).toBe(40);
    expect(pR1.y).toBe(60);
    expect(pR1.groupIds).toEqual(pR2.groupIds);
    expect(pR1.groupIds![0]).not.toBe('g1');
    expect(pR1.groupIds![1]).not.toBe('g2');

    // Label remaps containerId to copied r1 and is excluded from primaryIds
    expect((pL1 as TextElement).containerId).toBe(pR1.id);
    expect(result.primaryIds).not.toContain(pL1.id);
    expect(result.primaryIds).toContain(pR1.id);

    // Arrow keeps internal binding (remapped to pR1.id) and drops external binding
    const pastedArrow = pArrow as ArrowElement;
    expect(pastedArrow.startBinding?.elementId).toBe(pR1.id);
    expect(pastedArrow.endBinding).toBeUndefined();

    // Label pasted without its container loses dangling containerId
    expect((pOrphan as TextElement).containerId).toBeUndefined();
    expect(result.primaryIds).toContain(pOrphan.id);
  });

  it('builds a CreateInput from plain clipboard text', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const input = createTextInputFromPlainText('Hello\r\nPaste', {
      id: 'txt-1',
      centerAt: { x: 100, y: 100 },
      fontSize: 20,
      lineHeight: 1.25,
      env
    });

    expect(input.id).toBe('txt-1');
    expect(input.text).toBe('Hello\nPaste');
    expect(input.autoResize).toBe(true);
    expect(input.width).toBe(50);
    expect(input.height).toBe(50);
    expect(input.x).toBe(75);
    expect(input.y).toBe(75);
  });

  it('wraps a long pasted line', () => {
    const input = createTextInputFromPlainText('word '.repeat(200), {
      id: 'txt-1',
      centerAt: { x: 0, y: 0 },
      fontSize: 20,
      lineHeight: 1.25,
      env: createMockMeasureEnv({ charWidthFactor: 0.5 })
    });
    expect(input).toMatchObject({ width: 800, autoResize: false, x: -400 });
  });

  it('refuses a text over the limit with both numbers, and takes one at the limit', () => {
    expect(parseClipboardText('x'.repeat(200_000))).toEqual({
      kind: 'error',
      error: 'The text has 200,000 characters. A text on a whiteboard can have up to 100,000.'
    });
    expect(parseClipboardText('x'.repeat(100_000)).kind).toBe('text');
    expect(parseClipboardText('\r\n'.repeat(60_000)).kind).toBe('text');
  });

  it('strips groupIds when remapping a single member of a group without siblings', () => {
    const r1 = makeRect('r1', 10, 20, ['g-solo']);
    const lbl = {
      ...makeLabel('l1', 'r1', 20, 30),
      groupIds: ['g-solo']
    };

    let idCounter = 1;
    let seedCounter = 100;
    const result = remapAndOffsetElements([r1, lbl], {
      nextId: () => `dup-${idCounter++}`,
      nextSeed: () => seedCounter++,
      offset: { x: 20, y: 20 }
    });

    expect(result.elements[0].groupIds).toEqual([]);
    expect(result.elements[1].groupIds).toEqual([]);
  });
});
