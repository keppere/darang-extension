import { describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type ArrowElement } from '@ext/whiteboard/shared/format';
import { parseArrowElement } from '@ext/whiteboard/shared/parse';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  BOX_HANDLE_SIZE_PX,
  ENDPOINT_HANDLE_RADIUS_PX,
  HANDLE_HIT_RADIUS_PX,
  MIN_LINEAR_MIDDLE_HANDLE_PX,
  ROTATION_HANDLE_OFFSET_PX,
  computeHandleResizeBounds,
  computeResizedBox,
  getBoxHandleCursor,
  getBoxHandlePoints,
  getElementEndpoints,
  getElementInteriorHandles,
  getElementMiddleHandles,
  getRotationHandleGeometry,
  getVisibleBoxHandles,
  hitTestBoxHandle,
  hitTestEndpointHandle,
  hitTestInteriorHandle,
  hitTestMiddleHandle,
  hitTestRotationHandle
} from './handles';

const fakeArrowDef: ElementDefinition<ArrowElement> = {
  type: 'arrow',
  capabilities: {
    styles: ['stroke'],
    bindable: false,
    labelable: true,
    handles: 'endpoints'
  },
  createDefault: input => ({
    id: input.id,
    type: 'arrow',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 0,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style },
    points: [
      [0, 0],
      [input.width ?? 100, input.height ?? 0]
    ],
    startHead: 'none',
    endHead: 'arrow'
  }),
  parse: parseArrowElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

describe('box and endpoint handle helpers', () => {
  it('computes and hit-tests all 8 box handles scaled by zoom', () => {
    const box = { x: 100, y: 50, width: 80, height: 40 };
    const pts = getBoxHandlePoints(box);
    expect(pts.nw).toEqual({ x: 100, y: 50 });
    expect(pts.se).toEqual({ x: 180, y: 90 });
    expect(pts.n).toEqual({ x: 140, y: 50 });

    expect(hitTestBoxHandle(box, { x: 182, y: 91 }, 1)).toBe('se');
    expect(hitTestBoxHandle(box, { x: 182, y: 91 }, 4)).toBeUndefined();
    expect(getBoxHandleCursor('nw')).toBe('nwse-resize');
    expect(getBoxHandleCursor('ne')).toBe('nesw-resize');
    expect(getBoxHandleCursor('n')).toBe('ns-resize');
    expect(getBoxHandleCursor('e')).toBe('ew-resize');
  });

  it('extracts and hit-tests endpoint handles for endpoint-capable elements', () => {
    const arrow = fakeArrowDef.createDefault({ id: 'a1', x: 10, y: 20, width: 100, height: 50 });
    expect(getElementEndpoints(arrow, fakeArrowDef)).toEqual({
      start: { x: 10, y: 20 },
      end: { x: 110, y: 70 }
    });
    expect(hitTestEndpointHandle(arrow, fakeArrowDef, { x: 11, y: 21 }, 1)).toBe('start');
    expect(hitTestEndpointHandle(arrow, fakeArrowDef, { x: 112, y: 69 }, 1)).toBe('end');
    expect(hitTestEndpointHandle(arrow, fakeArrowDef, { x: 60, y: 45 }, 1)).toBeUndefined();
  });

  it('resizes boxes normally, with aspect ratio lock, from centre, and across flips', () => {
    const start = { x: 100, y: 100, width: 100, height: 50 };

    expect(computeResizedBox(start, 'se', { x: 20, y: 10 })).toEqual({
      x: 100,
      y: 100,
      width: 120,
      height: 60
    });

    // Flipped past nw corner
    expect(computeResizedBox(start, 'se', { x: -120, y: -70 })).toEqual({
      x: 80,
      y: 80,
      width: 20,
      height: 20
    });

    // Preserve aspect ratio (2:1)
    const locked = computeResizedBox(start, 'se', { x: 40, y: 100 }, { preserveAspect: true });
    expect(locked.width / locked.height).toBeCloseTo(2, 6);

    // Resize from centre (Alt)
    const centered = computeResizedBox(start, 'e', { x: 20, y: 0 }, { fromCenter: true });
    expect(centered).toEqual({ x: 80, y: 100, width: 140, height: 50 });

    // Clamping nw handle to minSize (without flipping) keeps opposite se edge anchored at (200, 150)
    const minClampedNw = computeResizedBox(start, 'nw', { x: 99, y: 49 }, { minSize: 4 });
    expect(minClampedNw.x + minClampedNw.width).toBe(200);
    expect(minClampedNw.y + minClampedNw.height).toBe(150);
    expect(minClampedNw.width).toBe(4);
    expect(minClampedNw.height).toBe(4);

    // fromCenter respects minSize around original center (150, 125)
    const minClampedCenter = computeResizedBox(
      start,
      'se',
      { x: -50, y: -25 },
      { fromCenter: true, minSize: 10 }
    );
    expect(minClampedCenter.width).toBe(10);
    expect(minClampedCenter.height).toBe(10);
    expect(minClampedCenter.x + minClampedCenter.width / 2).toBeCloseTo(150, 6);
    expect(minClampedCenter.y + minClampedCenter.height / 2).toBeCloseTo(125, 6);
  });

  it('computes rotated endpoints from unrotated box and returns signed raw handle resize bounds', () => {
    const rotatedArrow: ArrowElement = {
      ...fakeArrowDef.createDefault({ id: 'a2', x: 100, y: 50, width: 80, height: 20 }),
      angle: Math.PI / 2
    };
    const endpoints = getElementEndpoints(rotatedArrow, fakeArrowDef)!;
    // Unrotated center is (140, 60); start local (0,0) rotated +90deg -> (150, 20), end -> (130, 100)
    expect(endpoints.start.x).toBeCloseTo(150, 4);
    expect(endpoints.start.y).toBeCloseTo(20, 4);
    expect(endpoints.end.x).toBeCloseTo(130, 4);
    expect(endpoints.end.y).toBeCloseTo(100, 4);

    // Raw signed bounds preserve flips without normalizing or applying minSize
    expect(
      computeHandleResizeBounds({ x: 100, y: 100, width: 40, height: 20 }, 'se', {
        x: -120,
        y: -70
      })
    ).toEqual({
      x: 100,
      y: 100,
      width: -80,
      height: -50
    });
  });

  it('computes and hit-tests interior point handles and per-segment middle handles, hiding short middle segments', () => {
    expect(MIN_LINEAR_MIDDLE_HANDLE_PX).toBe(24);
    const straight = fakeArrowDef.createDefault({
      id: 'a-str',
      x: 10,
      y: 20,
      width: 100,
      height: 40
    });
    expect(getElementInteriorHandles(straight, fakeArrowDef)).toEqual([]);
    expect(getElementMiddleHandles(straight, fakeArrowDef, 1)).toEqual([
      { segmentIndex: 0, point: { x: 60, y: 40 } }
    ]);
    expect(hitTestMiddleHandle(straight, fakeArrowDef, { x: 62, y: 41 }, 1)).toBe(0);
    expect(hitTestMiddleHandle(straight, fakeArrowDef, { x: 80, y: 41 }, 1)).toBeUndefined();

    const bentCurved: ArrowElement = {
      ...straight,
      pathType: 'curved',
      points: [
        [0, 0],
        [30, 80],
        [100, 40]
      ]
    };
    expect(getElementInteriorHandles(bentCurved, fakeArrowDef)).toEqual([
      { pointIndex: 1, point: { x: 40, y: 100 } }
    ]);
    expect(hitTestInteriorHandle(bentCurved, fakeArrowDef, { x: 42, y: 98 }, 1)).toBe(1);
    const curvedMids = getElementMiddleHandles(bentCurved, fakeArrowDef, 1);
    expect(curvedMids).toHaveLength(2);
    expect(hitTestMiddleHandle(bentCurved, fakeArrowDef, curvedMids[1].point, 1)).toBe(1);

    const elbow2: ArrowElement = {
      ...straight,
      pathType: 'elbow',
      startBinding: { elementId: 's1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 's2', anchor: [0.5, 0], mode: 'orbit', axis: 'vertical' }
    };
    // Mixed L-shape: segment 0 (0,0)->(100,0) mid=(60,20); segment 1 (100,0)->(100,40) mid=(110,40)
    expect(getElementInteriorHandles(elbow2, fakeArrowDef)).toEqual([]);
    expect(getElementMiddleHandles(elbow2, fakeArrowDef, 1)).toEqual([
      { segmentIndex: 0, point: { x: 60, y: 20 } },
      { segmentIndex: 1, point: { x: 110, y: 40 } }
    ]);

    const elbow4: ArrowElement = {
      ...straight,
      pathType: 'elbow',
      points: [
        [0, 0],
        [70, 0],
        [70, 40],
        [100, 40]
      ]
    };
    // Corners have no interior point handles; every route segment >= 24px gets a middle handle
    expect(getElementInteriorHandles(elbow4, fakeArrowDef)).toEqual([]);
    expect(getElementMiddleHandles(elbow4, fakeArrowDef, 1)).toEqual([
      { segmentIndex: 0, point: { x: 45, y: 20 } },
      { segmentIndex: 1, point: { x: 80, y: 40 } },
      { segmentIndex: 2, point: { x: 95, y: 60 } }
    ]);

    // 4-point sharp arrow with one short segment (< 24px at zoom 1) hides only that segment's middle handle
    const fourPts: ArrowElement = {
      ...straight,
      pathType: 'sharp',
      points: [
        [0, 0],
        [12, 0],
        [60, 0],
        [100, 40]
      ]
    };
    expect(getElementInteriorHandles(fourPts, fakeArrowDef)).toEqual([
      { pointIndex: 1, point: { x: 22, y: 20 } },
      { pointIndex: 2, point: { x: 70, y: 20 } }
    ]);
    const zoom1Mids = getElementMiddleHandles(fourPts, fakeArrowDef, 1);
    expect(zoom1Mids.map(m => m.segmentIndex)).toEqual([1, 2]);
    expect(hitTestMiddleHandle(fourPts, fakeArrowDef, { x: 16, y: 20 }, 1)).toBeUndefined();
    // Zooming in to 2 makes the 12px segment 24 screen px -> middle handle reappears
    expect(getElementMiddleHandles(fourPts, fakeArrowDef, 2).map(m => m.segmentIndex)).toEqual([
      0, 1, 2
    ]);
  });

  it('uses compact handle sizes, hides cramped middle handles, and hit-tests handles & rotation handle across zooms and angles', () => {
    expect(BOX_HANDLE_SIZE_PX).toBe(6);
    expect(ENDPOINT_HANDLE_RADIUS_PX).toBe(4);
    expect(HANDLE_HIT_RADIUS_PX).toBe(8);
    expect(ROTATION_HANDLE_OFFSET_PX).toBe(20);

    // Cramped box (16x40 at zoom 1): hides n/s, keeps corners and e/w
    expect(getVisibleBoxHandles({ x: 0, y: 0, width: 16, height: 40 }, 1)).toEqual([
      'nw',
      'ne',
      'se',
      'sw',
      'e',
      'w'
    ]);
    // At zoom 2, screen width is 32 >= 20 -> shows n/s again
    expect(getVisibleBoxHandles({ x: 0, y: 0, width: 16, height: 40 }, 2)).toContain('n');
    expect(hitTestBoxHandle({ x: 0, y: 0, width: 16, height: 16 }, { x: 8, y: 0 }, 1)).toBe('nw');

    // Rotated box (angle = π/2) at zoom 0.5 and zoom 2
    const box = { x: 100, y: 50, width: 80, height: 40 };
    const angle = Math.PI / 2;
    const pts = getBoxHandlePoints(box, angle);
    // Center is (140, 70): nw (100, 50) rotated +90deg -> (160, 30)
    expect(pts.nw.x).toBeCloseTo(160, 5);
    expect(pts.nw.y).toBeCloseTo(30, 5);

    // 10px offset in scene space at zoom 0.5 is 5px screen <= 8px -> hits; at zoom 2 is 20px screen > 8px -> misses
    expect(hitTestBoxHandle(box, { x: pts.nw.x + 10, y: pts.nw.y }, 0.5, angle)).toBe('nw');
    expect(hitTestBoxHandle(box, { x: pts.nw.x + 10, y: pts.nw.y }, 2, angle)).toBeUndefined();

    // Rotation handle sits 20px in screen space outward from rotated top-center
    const geomZoom2 = getRotationHandleGeometry(box, 2, angle);
    // At angle π/2, top edge faces +x -> stemStart (160, 70), offset 20/2 = 10 -> handleCenter (170, 70)
    expect(geomZoom2.stemStart.x).toBeCloseTo(160, 5);
    expect(geomZoom2.stemStart.y).toBeCloseTo(70, 5);
    expect(geomZoom2.handleCenter.x).toBeCloseTo(170, 5);
    expect(geomZoom2.handleCenter.y).toBeCloseTo(70, 5);

    // Hit tolerance scales with zoom (8px screen = 4 scene units at zoom 2)
    expect(hitTestRotationHandle(box, { x: 173.5, y: 70 }, 2, angle)).toBe(true);
    expect(hitTestRotationHandle(box, { x: 174.5, y: 70 }, 2, angle)).toBe(false);
    expect(hitTestRotationHandle(box, { x: 174.5, y: 70 }, 0.5, angle)).toBe(false);
    const geomZoom05 = getRotationHandleGeometry(box, 0.5, angle);
    expect(geomZoom05.handleCenter.x).toBeCloseTo(200, 5);
    expect(hitTestRotationHandle(box, { x: 215, y: 70 }, 0.5, angle)).toBe(true);
  });
});
