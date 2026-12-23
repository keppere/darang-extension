import { describe, expect, it, vi } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  createEmptyScene,
  type TextElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import { createReconciler } from '@ext/whiteboard/renderer/core/reconcile';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry, registerBuiltInElements } from '../index';
import { describeElementContract } from '../contractTest';
import { textElement } from './index';

describeElementContract(textElement, {
  createInput: {
    text: 'Hello',
    width: 120,
    height: 40
  },
  hitPoint: el => ({ x: el.x + el.width / 2, y: el.y + el.height / 2 }),
  missPoint: el => ({ x: el.x - 100, y: el.y - 100 })
});

describe('textElement behaviour', () => {
  it('delegates wrapping and measurement exclusively to MeasureEnv', () => {
    const baseEnv = createMockMeasureEnv({ charWidthFactor: 0.6 });
    const measureSpy = vi.fn(baseEnv.measureText);

    const autoText = textElement.createDefault({
      id: 't-auto',
      x: 10,
      y: 20,
      width: 120,
      height: 25,
      text: 'Hello world',
      fontSize: 20,
      lineHeight: 1.25,
      autoResize: true,
      style: { stroke: 'blue' }
    });

    const autoOps = textElement.draw(autoText, { measureText: measureSpy });
    expect(measureSpy).toHaveBeenCalledWith({
      text: 'Hello world',
      font: 'hand',
      fontSize: 20,
      lineHeight: 1.25,
      maxWidth: undefined
    });
    expect(autoOps).toEqual([
      {
        kind: 'text',
        text: 'Hello world',
        lines: ['Hello world'],
        bounds: { x: 0, y: 0, width: 120, height: 25 },
        color: 'blue',
        font: 'hand',
        fontSize: 20,
        lineHeight: 1.25,
        align: 'left',
        verticalAlign: 'top'
      }
    ]);

    const wrappedText = textElement.createDefault({
      id: 't-wrap',
      x: 10,
      y: 20,
      width: 60,
      height: 50,
      text: 'abcdefghij',
      fontSize: 20,
      lineHeight: 1.25,
      autoResize: false
    });
    const wrappedOps = textElement.draw(wrappedText, { measureText: measureSpy });
    expect(measureSpy).toHaveBeenLastCalledWith({
      text: 'abcdefghij',
      font: 'hand',
      fontSize: 20,
      lineHeight: 1.25,
      maxWidth: 60
    });
    expect(wrappedOps[0].kind).toBe('text');
    if (wrappedOps[0].kind === 'text') {
      expect(wrappedOps[0].lines).toEqual(['abcde', 'fghij']);
    }
  });

  it('scales fontSize on corner resize and wraps height on horizontal side resize', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.6 });
    const el = textElement.createDefault({
      id: 't1',
      x: 100,
      y: 100,
      width: 120,
      height: 25,
      text: '0123456789',
      fontSize: 20,
      lineHeight: 1.25,
      autoResize: true
    });

    const cornerScaled = textElement.resize(
      el,
      { kind: 'box', bounds: { x: 100, y: 100, width: 240, height: 50 }, handle: 'se' },
      env
    );
    expect(cornerScaled.fontSize).toBe(40);
    expect(cornerScaled.width).toBe(240);
    expect(cornerScaled.height).toBe(50);

    // Narrowing via east handle switches autoResize to false and wraps into 2 lines.
    const wrapped = textElement.resize(
      el,
      { kind: 'box', bounds: { x: 100, y: 100, width: 60, height: 25 }, handle: 'e' },
      env
    );
    expect(wrapped.autoResize).toBe(false);
    expect(wrapped.fontSize).toBe(20);
    expect(wrapped.width).toBe(60);
    expect(wrapped.height).toBe(50);
  });

  it('wraps shape labels on createDefault + draw after reconcile while keeping arrow labels auto-sized', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const reg = createElementRegistry();
    registerBuiltInElements(reg);
    const reconcile = createReconciler({ elements: reg, env });

    const rect = reg.require('rectangle').createDefault({
      id: 'r1',
      x: 0,
      y: 0,
      width: 100,
      height: 60
    });
    const shapeLabel = textElement.createDefault({
      id: 'l1',
      x: 0,
      y: 0,
      containerId: 'r1',
      text: 'One Two Three Four Five',
      fontSize: 16,
      lineHeight: 1.25
    });
    expect(shapeLabel.autoResize).toBe(false);

    const arrow = reg.require('arrow').createDefault({
      id: 'a1',
      x: 0,
      y: 200,
      points: [
        [0, 0],
        [200, 0]
      ]
    });
    const arrowLabel = textElement.createDefault({
      id: 'al1',
      x: 0,
      y: 200,
      containerId: 'a1',
      labelPosition: 0.5,
      text: 'Service Call',
      fontSize: 16,
      lineHeight: 1.25
    });
    expect(arrowLabel.autoResize).toBe(true);

    const scene: WhiteboardScene = {
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: [rect, shapeLabel, arrow, arrowLabel]
    };
    const reconciled = reconcile(createEmptyScene(), scene);
    const drawnShapeLabel = textElement.draw(
      reconciled.elements.find(e => e.id === 'l1') as TextElement,
      { measureText: env.measureText }
    );
    expect(drawnShapeLabel[0].kind).toBe('text');
    if (drawnShapeLabel[0].kind === 'text') {
      expect(drawnShapeLabel[0].lines?.length).toBeGreaterThan(1);
    }

    // Even if a shape label explicitly carries autoResize: true, drawing inside its reconciled box wraps.
    const legacyShapeLabel: TextElement = {
      ...(reconciled.elements.find(e => e.id === 'l1') as TextElement),
      autoResize: true
    };
    const legacyOps = textElement.draw(legacyShapeLabel, { measureText: env.measureText });
    if (legacyOps[0].kind === 'text') {
      expect(legacyOps[0].lines?.length).toBeGreaterThan(1);
    }

    const drawnArrowLabel = textElement.draw(
      reconciled.elements.find(e => e.id === 'al1') as TextElement,
      { measureText: env.measureText }
    );
    if (drawnArrowLabel[0].kind === 'text') {
      expect(drawnArrowLabel[0].lines).toEqual(['Service Call']);
    }
  });

  it('preserves the stationary anchored edge when flipping text handles negatively', () => {
    const env = createMockMeasureEnv({ charWidthFactor: 0.5 });
    const el = textElement.createDefault({
      id: 't-flip',
      x: 100,
      y: 100,
      width: 60,
      height: 25,
      text: 'Hello!',
      fontSize: 20,
      lineHeight: 1.25,
      autoResize: true
    });

    // Dragging 'se' left past x=100 flips X; stationary edge x=100 becomes right edge.
    const flippedSe = textElement.resize(
      el,
      { kind: 'box', bounds: { x: 100, y: 100, width: -30, height: 25 }, handle: 'se' },
      env
    );
    expect(flippedSe.x + flippedSe.width).toBeCloseTo(100, 6);

    // Dragging 'nw' right past x+width=160 flips X; stationary edge x=160 becomes left edge.
    const flippedNw = textElement.resize(
      el,
      { kind: 'box', bounds: { x: 190, y: 100, width: -30, height: 25 }, handle: 'nw' },
      env
    );
    expect(flippedNw.x).toBeCloseTo(160, 6);
  });
});
