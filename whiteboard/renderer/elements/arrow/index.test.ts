import { describe, expect, it } from 'vitest';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { describeElementContract } from '../contractTest';
import { arrowElement } from './index';

describeElementContract(arrowElement, {
  hitPoint: el => ({ x: el.x + el.points[0][0], y: el.y + el.points[0][1] }),
  missPoint: el => ({ x: el.x - 100, y: el.y - 100 })
});

describe('arrowElement behaviour', () => {
  const env = createMockMeasureEnv();

  it('hits both the shaft and the arrowhead wings', () => {
    const arrow = arrowElement.createDefault({
      id: 'a1',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [100, 0]
      ],
      startHead: 'none',
      endHead: 'arrow',
      style: { strokeWidth: 2 }
    });

    expect(arrowElement.hitTest(arrow, { x: 50, y: 0 }, 2)).toBe(true);
    // Arrowhead wing tip at ~25 px back and ~25*sin(20deg) = 8.55 px off the axis.
    expect(arrowElement.hitTest(arrow, { x: 77, y: 8 }, 2)).toBe(true);
    expect(arrowElement.hitTest(arrow, { x: 50, y: 20 }, 2)).toBe(false);
  });

  it('provides a centred textBox and updates/clears endpoint bindings on resize', () => {
    const arrow = arrowElement.createDefault({
      id: 'a1',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [200, 0]
      ],
      startBinding: { elementId: 's1', anchor: [1, 0.5], mode: 'orbit' },
      endBinding: { elementId: 'e1', anchor: [0, 0.5], mode: 'orbit' }
    });

    const textBox = arrowElement.textBox?.(arrow);
    expect(textBox).toBeDefined();
    if (textBox) {
      expect(textBox.x + textBox.width / 2).toBeCloseTo(100, 6);
      expect(textBox.y + textBox.height / 2).toBeCloseTo(0, 6);
    }

    // Moving end without binding clears endBinding while preserving startBinding.
    const unboundEnd = arrowElement.resize(
      arrow,
      { kind: 'endpoint', handle: 'end', point: { x: 250, y: 10 }, snapAngle: true },
      env
    );
    expect(unboundEnd.startBinding).toEqual(arrow.startBinding);
    expect(unboundEnd.endBinding).toBeUndefined();
    expect(unboundEnd.y + unboundEnd.points[1][1]).toBe(0);

    // Moving start with a new binding replaces startBinding.
    const reboundStart = arrowElement.resize(
      unboundEnd,
      {
        kind: 'endpoint',
        handle: 'start',
        point: { x: 10, y: 20 },
        binding: { elementId: 's2', anchor: [0.5, 0.5], mode: 'inside' }
      },
      env
    );
    expect(reboundStart.startBinding).toEqual({
      elementId: 's2',
      anchor: [0.5, 0.5],
      mode: 'inside'
    });
  });

  it('draws arrowheads for none/arrow, clean/rough, and wraps label gap via clip op', () => {
    const cleanArrow = arrowElement.createDefault({
      id: 'a-clean',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [100, 0]
      ],
      startHead: 'arrow',
      endHead: 'arrow',
      style: { roughness: 0 }
    });
    const cleanOps = arrowElement.draw(cleanArrow, { measureText: env.measureText });
    // 1 shaft path + 2 arrowhead paths
    expect(cleanOps).toHaveLength(3);
    expect(cleanOps.every(op => op.kind === 'path')).toBe(true);

    const noHeadArrow = arrowElement.createDefault({
      ...cleanArrow,
      id: 'a-none',
      startHead: 'none',
      endHead: 'none'
    });
    expect(arrowElement.draw(noHeadArrow, { measureText: env.measureText })).toHaveLength(1);

    const roughArrow = arrowElement.createDefault({
      ...cleanArrow,
      id: 'a-rough',
      seed: 42,
      style: { roughness: 1 }
    });
    const labelBox = { x: 30, y: -12, width: 40, height: 24 };
    const clippedOps = arrowElement.draw(roughArrow, {
      measureText: env.measureText,
      labelBox
    });

    expect(clippedOps).toHaveLength(1);
    expect(clippedOps[0].kind).toBe('clip');
    if (clippedOps[0].kind === 'clip') {
      expect(clippedOps[0].mode).toBe('exclude');
      expect(clippedOps[0].rect).toEqual(labelBox);
      expect(clippedOps[0].ops.length).toBeGreaterThanOrEqual(3);
      expect(clippedOps[0].ops.every(op => op.kind === 'rough')).toBe(true);
    }
  });

  it('supports curved and elbow hit testing, curve bounds, tangent arrowheads, and label placement', () => {
    const curved = arrowElement.createDefault({
      id: 'a-curved',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [100, 60],
        [200, 0]
      ],
      pathType: 'curved',
      style: { roughness: 0, strokeWidth: 2, strokeStyle: 'dashed' }
    });
    // Hits on the bent apex (100, 60), misses on the straight chord (100, 0)
    expect(arrowElement.hitTest(curved, { x: 100, y: 60 }, 2)).toBe(true);
    expect(arrowElement.hitTest(curved, { x: 100, y: 0 }, 2)).toBe(false);
    // Clean style uses cubic Bezier C commands
    const curvedOps = arrowElement.draw(curved, { measureText: env.measureText });
    expect(curvedOps[0].kind).toBe('path');
    if (curvedOps[0].kind === 'path') {
      expect(curvedOps[0].commands.some(c => c.cmd === 'C')).toBe(true);
    }
    // Arrowhead at (200, 0) follows end tangent (pointing down-right, so left/right wings straddle tangent, not horizontal chord)
    if (curvedOps[1] && curvedOps[1].kind === 'path') {
      const xs = curvedOps[1].commands.map(c => ('x' in c ? c.x : 0));
      const ys = curvedOps[1].commands.map(c => ('y' in c ? c.y : 0));
      expect(Math.max(...ys)).toBeGreaterThan(2);
      expect(Math.min(...xs)).toBeLessThan(195);
    }
    // Label textBox centers on the curve apex (y = 60), not on chord y = 0
    const curvedTextBox = arrowElement.textBox?.(curved);
    expect(curvedTextBox).toBeDefined();
    if (curvedTextBox) {
      expect(curvedTextBox.y + curvedTextBox.height / 2).toBeCloseTo(60, 0);
    }

    // Rough curved arrow uses roughjs path (cubic curves), preserves dashed/dotted
    const roughCurved = arrowElement.createDefault({
      ...curved,
      id: 'a-curved-rough',
      style: { roughness: 1, strokeStyle: 'dotted' }
    });
    const roughOps = arrowElement.draw(roughCurved, { measureText: env.measureText });
    expect(roughOps[0].kind).toBe('rough');
    if (roughOps[0].kind === 'rough') {
      expect(roughOps[0].drawable.shape).toBe('path');
      expect(roughOps[0].strokeStyle).toBe('dotted');
    }

    // Bounds contain the full curve even when the cubic bulges beyond the 3 control points
    const asymCurved = arrowElement.createDefault({
      id: 'a-asym',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [10, 40],
        [200, 0]
      ],
      pathType: 'curved'
    });
    expect(arrowElement.bounds(asymCurved).height).toBeGreaterThan(40);

    // Elbow arrow hits along orthogonal corners and misses diagonal chord
    const elbow = arrowElement.createDefault({
      id: 'a-elbow',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [120, 80]
      ],
      pathType: 'elbow',
      startBinding: { elementId: 's1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 's2', anchor: [0.5, 0], mode: 'orbit', axis: 'vertical' }
    });
    expect(arrowElement.hitTest(elbow, { x: 120, y: 0 }, 2)).toBe(true);
    expect(arrowElement.hitTest(elbow, { x: 60, y: 40 }, 2)).toBe(false);
    // Label sits at arc-length 0.5 along L (length 200 -> (100, 0))
    const elbowTextBox = arrowElement.textBox?.(elbow);
    expect(elbowTextBox).toBeDefined();
    if (elbowTextBox) {
      expect(elbowTextBox.x + elbowTextBox.width / 2).toBeCloseTo(100, 5);
      expect(elbowTextBox.y + elbowTextBox.height / 2).toBeCloseTo(0, 5);
    }
  });

  it('handles 5-point elbow endpoint resize while keeping first/last segment orientation and preserving interior corners', () => {
    const elbow5 = arrowElement.createDefault({
      id: 'a-e5',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [60, 0],
        [60, 80],
        [140, 80],
        [140, 30]
      ],
      pathType: 'elbow'
    });

    const movedStart = arrowElement.resize(
      elbow5,
      { kind: 'endpoint', handle: 'start', point: { x: -20, y: 20 } },
      env
    );
    expect(movedStart.points.map(([px, py]) => [movedStart.x + px, movedStart.y + py])).toEqual([
      [-20, 20],
      [60, 20],
      [60, 80],
      [140, 80],
      [140, 30]
    ]);

    const movedEnd = arrowElement.resize(
      movedStart,
      { kind: 'endpoint', handle: 'end', point: { x: 180, y: 10 } },
      env
    );
    expect(movedEnd.points.map(([px, py]) => [movedEnd.x + px, movedEnd.y + py])).toEqual([
      [-20, 20],
      [60, 20],
      [60, 80],
      [180, 80],
      [180, 10]
    ]);
  });
});
