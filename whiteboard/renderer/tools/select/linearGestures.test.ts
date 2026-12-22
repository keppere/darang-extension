import { describe, expect, it } from 'vitest';
import {
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type LineElement
} from '@ext/whiteboard/shared/format';
import {
  createMockEditorContext,
  createScenePointerEvent
} from '@ext/whiteboard/renderer/core/testContext';
import {
  arrowElement,
  lineElement,
  rectangleElement,
  registerBuiltInElements
} from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { computeElbowPoints } from '@ext/whiteboard/renderer/elements/shared/linearPath';
import { createSelectTool } from '../select';

function makeRegistry() {
  const reg = createElementRegistry();
  registerBuiltInElements(reg);
  return reg;
}

describe('select linearGestures (middle bend & bound bent arrows)', () => {
  it('bends a 2-point curved line into 3 points with live draft and one history entry, cancels on Escape, and ignores click without movement', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const line = lineElement.createDefault({
      id: 'l1',
      x: 100,
      y: 100,
      points: [
        [0, 0],
        [200, 0]
      ],
      pathType: 'curved'
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [line]
      },
      selection: ['l1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Click middle handle (200, 100) without movement -> no commit
    const clickOnly = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 200, y: 100 } }),
      ctx
    );
    expect(clickOnly).not.toBeNull();
    clickOnly?.up(createScenePointerEvent({ point: { x: 200, y: 100 } }));
    expect(ctx.getCommitCount()).toBe(0);

    // Drag middle handle to (200, 160) and cancel -> no commit, draft cleared
    const cancelled = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 200, y: 100 } }),
      ctx
    );
    cancelled?.move(createScenePointerEvent({ point: { x: 200, y: 160 } }));
    expect(ctx.getDraftElements()?.get('l1')).toBeDefined();
    cancelled?.cancel();
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getCommitCount()).toBe(0);

    // Drag middle handle to (200, 160) and release -> bends into 3 points in 1 commit
    const bendG = tool.onPointerDown(createScenePointerEvent({ point: { x: 200, y: 100 } }), ctx);
    bendG?.move(createScenePointerEvent({ point: { x: 200, y: 160 } }));
    const draft = ctx.getDraftElements()?.get('l1') as LineElement;
    expect(draft.points).toHaveLength(3);
    expect(draft.x + draft.points[1][0]).toBeCloseTo(200, 5);
    expect(draft.y + draft.points[1][1]).toBeCloseTo(160, 5);

    bendG?.up(createScenePointerEvent({ point: { x: 200, y: 160 } }));
    expect(ctx.getDraftElements()).toBeUndefined();
    expect(ctx.getCommitCount()).toBe(1);
    const bent = ctx.getElement('l1') as LineElement;
    expect(bent.points).toEqual([
      [0, 0],
      [100, 60],
      [200, 0]
    ]);
    expect(bent.pathType).toBe('curved');

    // Dragging an endpoint keeps the bend point in scene space (200, 160)
    const endG = tool.onPointerDown(createScenePointerEvent({ point: { x: 300, y: 100 } }), ctx);
    endG?.move(createScenePointerEvent({ point: { x: 340, y: 120 } }));
    endG?.up(createScenePointerEvent({ point: { x: 340, y: 120 } }));
    const resized = ctx.getElement('l1') as LineElement;
    expect(resized.points).toHaveLength(3);
    expect(resized.x + resized.points[1][0]).toBeCloseTo(200, 5);
    expect(resized.y + resized.points[1][1]).toBeCloseTo(160, 5);
    expect(resized.x + resized.points[2][0]).toBeCloseTo(340, 5);
    expect(resized.y + resized.points[2][1]).toBeCloseTo(120, 5);

    // Dragging middle handle within 6 screen px of straight start-end line removes the bend
    // Start is (100, 100), end is (340, 120) -> midpoint is (220, 110); release at (220, 113) (<= 6px at zoom 1)
    const straightenG = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 200, y: 160 } }),
      ctx
    );
    straightenG?.move(createScenePointerEvent({ point: { x: 220, y: 113 } }));
    straightenG?.up(createScenePointerEvent({ point: { x: 220, y: 113 } }));
    const straightened = ctx.getElement('l1') as LineElement;
    expect(straightened.points).toHaveLength(2);
    expect(straightened.pathType).toBe('curved');
  });

  it('moves the middle segment on an elbow arrow and straightens within 6 screen px of the automatic route', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const elbowArrow = arrowElement.createDefault({
      id: 'a1',
      x: 100,
      y: 100,
      points: [
        [0, 0],
        [200, 100]
      ],
      pathType: 'elbow',
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });

    const ctx = createMockEditorContext({
      viewport: { scrollX: 0, scrollY: 0, zoom: 2 },
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [elbowArrow]
      },
      selection: ['a1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Automatic middle segment is at x=200, midpoint (200, 150). Drag to x=250 -> stores 4-point route.
    const bendG = tool.onPointerDown(createScenePointerEvent({ point: { x: 200, y: 150 } }), ctx);
    bendG?.move(createScenePointerEvent({ point: { x: 250, y: 170 } }));
    bendG?.up(createScenePointerEvent({ point: { x: 250, y: 170 } }));

    const bent = ctx.getElement('a1') as ArrowElement;
    expect(bent.points).toHaveLength(4);
    expect(bent.points.map(([px, py]) => [bent.x + px, bent.y + py])).toEqual([
      [100, 100],
      [250, 100],
      [250, 200],
      [300, 200]
    ]);

    // At zoom=2, 6 screen px = 3 scene units. Releasing at x=204 (4 scene = 8px) keeps stored route; x=202 (2 scene = 4px) merges back to 2-pt auto route
    const stayBentG = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 250, y: 150 } }),
      ctx
    );
    stayBentG?.move(createScenePointerEvent({ point: { x: 204, y: 150 } }));
    stayBentG?.up(createScenePointerEvent({ point: { x: 204, y: 150 } }));
    expect((ctx.getElement('a1') as ArrowElement).points).toHaveLength(4);

    const straightenG = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 204, y: 150 } }),
      ctx
    );
    straightenG?.move(createScenePointerEvent({ point: { x: 202, y: 150 } }));
    straightenG?.up(createScenePointerEvent({ point: { x: 202, y: 150 } }));
    expect((ctx.getElement('a1') as ArrowElement).points).toHaveLength(2);
  });

  it('keeps bend and updates bound arrow draft when dragging its target shape', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 0, y: 100, width: 100, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 300, y: 100, width: 100, height: 60 });
    const arrow = arrowElement.createDefault({
      id: 'a1',
      x: 106,
      y: 130,
      points: [
        [0, 0],
        [94, 80],
        [188, 0]
      ],
      pathType: 'curved',
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2, arrow]
      },
      selection: ['r1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Drag r1 (from top stroke at x=25, y=100, clear of handles) down by 40px -> bound arrow draft moves start endpoint, preserves bend at (200, 210) and pathType='curved'
    const dragR1 = tool.onPointerDown(createScenePointerEvent({ point: { x: 25, y: 100 } }), ctx);
    dragR1?.move(createScenePointerEvent({ point: { x: 25, y: 140 } }));
    const arrowDraft = ctx.getDraftElements()?.get('a1') as ArrowElement;
    expect(arrowDraft.pathType).toBe('curved');
    expect(arrowDraft.points).toHaveLength(3);
    expect(arrowDraft.x + arrowDraft.points[0][0]).toBeCloseTo(106, 4);
    expect(arrowDraft.y + arrowDraft.points[0][1]).toBeCloseTo(170, 4);
    expect(arrowDraft.x + arrowDraft.points[1][0]).toBeCloseTo(200, 4);
    expect(arrowDraft.y + arrowDraft.points[1][1]).toBeCloseTo(210, 4);

    dragR1?.up(createScenePointerEvent({ point: { x: 25, y: 140 } }));
    const committedArrow = ctx.getElement('a1') as ArrowElement;
    expect(committedArrow.points).toHaveLength(3);
    expect(committedArrow.pathType).toBe('curved');
    expect(committedArrow.y + committedArrow.points[0][1]).toBeCloseTo(170, 4);
  });

  it('bends a straight elbow arrow into a U when dragged sideways, and straightens it again', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const arrow = arrowElement.createDefault({
      id: 'u1',
      x: 100,
      y: 100,
      points: [
        [0, 0],
        [200, 0]
      ],
      pathType: 'elbow'
    });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [arrow]
      },
      selection: ['u1']
    });
    ctx.getElementDefinition = type => elements.get(type);
    const drag = (from: { x: number; y: number }, to: { x: number; y: number }): ArrowElement => {
      const gesture = tool.onPointerDown(createScenePointerEvent({ point: from }), ctx);
      gesture?.move(createScenePointerEvent({ point: to }));
      gesture?.up(createScenePointerEvent({ point: to }));
      return ctx.getElements()[0] as ArrowElement;
    };

    const bent = drag({ x: 200, y: 100 }, { x: 210, y: 180 });
    expect(computeElbowPoints(bent).map(([x, y]) => [x + bent.x, y + bent.y])).toEqual([
      [100, 100],
      [100, 180],
      [300, 180],
      [300, 100]
    ]);

    const straight = drag({ x: 200, y: 180 }, { x: 200, y: 102 });
    expect(straight.points).toHaveLength(2);
  });

  it('inserts a point from a middle handle then adds another on a new half, moves/removes interior points, and skips no-op releases', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const line = lineElement.createDefault({
      id: 'l-multi',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [200, 0]
      ],
      pathType: 'curved'
    });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [line]
      },
      selection: ['l-multi']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // 1. Middle-handle drag released within 6 screen px of straight chord -> no-op, 0 commits
    const noopDrag = tool.onPointerDown(createScenePointerEvent({ point: { x: 100, y: 0 } }), ctx);
    noopDrag?.move(createScenePointerEvent({ point: { x: 100, y: 50 } }));
    noopDrag?.up(createScenePointerEvent({ point: { x: 100, y: 4 } }));
    expect(ctx.getCommitCount()).toBe(0);
    expect((ctx.getElement('l-multi') as LineElement).points).toHaveLength(2);

    // 2. Drag middle handle to (100, 60) -> 3 points
    const bend1 = tool.onPointerDown(createScenePointerEvent({ point: { x: 100, y: 0 } }), ctx);
    bend1?.move(createScenePointerEvent({ point: { x: 100, y: 60 } }));
    bend1?.up(createScenePointerEvent({ point: { x: 100, y: 60 } }));
    expect(ctx.getCommitCount()).toBe(1);
    const threePt = ctx.getElement('l-multi') as LineElement;
    expect(threePt.points).toHaveLength(3);

    // 3. Drag the middle handle on the second half (curved handle on segment 1) -> 4 points
    const secondHalfMid = { x: 150, y: 36 };
    const bend2 = tool.onPointerDown(createScenePointerEvent({ point: secondHalfMid }), ctx);
    bend2?.move(createScenePointerEvent({ point: { x: 160, y: -40 } }));
    bend2?.up(createScenePointerEvent({ point: { x: 160, y: -40 } }));
    expect(ctx.getCommitCount()).toBe(2);
    const fourPt = ctx.getElement('l-multi') as LineElement;
    expect(fourPt.points).toHaveLength(4);
    expect(fourPt.x + fourPt.points[1][0]).toBeCloseTo(100, 5);
    expect(fourPt.y + fourPt.points[1][1]).toBeCloseTo(60, 5);
    expect(fourPt.x + fourPt.points[2][0]).toBeCloseTo(160, 5);
    expect(fourPt.y + fourPt.points[2][1]).toBeCloseTo(-40, 5);

    // 4. Move interior point 1 to (80, 90)
    const moveInterior = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 100, y: 60 } }),
      ctx
    );
    moveInterior?.move(createScenePointerEvent({ point: { x: 80, y: 90 } }));
    moveInterior?.up(createScenePointerEvent({ point: { x: 80, y: 90 } }));
    expect(ctx.getCommitCount()).toBe(3);
    const movedPt = ctx.getElement('l-multi') as LineElement;
    expect(movedPt.points).toHaveLength(4);
    expect(movedPt.x + movedPt.points[1][0]).toBeCloseTo(80, 5);
    expect(movedPt.y + movedPt.points[1][1]).toBeCloseTo(90, 5);

    // 5. Drag interior point 1 within 6px of straight line between neighbours (0,0) and (160,-40) -> removes it (back to 3 pts)
    // At x=80, straight line y = -20. Releasing at (80, -16) is within 4px < 6px.
    const removeInterior = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 80, y: 90 } }),
      ctx
    );
    removeInterior?.move(createScenePointerEvent({ point: { x: 80, y: -16 } }));
    removeInterior?.up(createScenePointerEvent({ point: { x: 80, y: -16 } }));
    expect(ctx.getCommitCount()).toBe(4);
    const removedPt = ctx.getElement('l-multi') as LineElement;
    expect(removedPt.points).toHaveLength(3);
    expect(removedPt.x + removedPt.points[1][0]).toBeCloseTo(160, 5);
    expect(removedPt.y + removedPt.points[1][1]).toBeCloseTo(-40, 5);
  });

  it('enforces handle priority (ends > interior > middle) and hides middle handles on segments shorter than 24 screen px', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    // Segment 0: (0,0)->(12,0) length 12 < 24px; segment 1: (12,0)->(42,0) length 30 >= 24px
    // At (6, 0): overlaps end (0,0) (dist 6) and interior (12,0) (dist 6) -> end wins.
    // At (13, 0): overlaps interior (12,0) (dist 1) and seg 1 middle (27,0) (dist 14 > 8);
    // test overlapping interior (12,0) and seg 1 middle (21,0) on a 18px seg? Wait: seg >= 24px means mid is >= 12px from interior,
    // so place a 25px segment (12,0)->(37,0) with mid at (24.5,0): at (18, 0), dist to interior (12,0) is 6 <= 8 AND dist to mid (24.5,0) is 6.5 <= 8!
    const line = lineElement.createDefault({
      id: 'l-prio',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [12, 0],
        [37, 0]
      ],
      pathType: 'sharp'
    });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [line]
      },
      selection: ['l-prio']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Overlap between start (0,0) and interior (12,0) at x=5 -> start endpoint moves
    const hitEnd = tool.onPointerDown(createScenePointerEvent({ point: { x: 5, y: 0 } }), ctx);
    hitEnd?.move(createScenePointerEvent({ point: { x: -20, y: 0 } }));
    hitEnd?.up(createScenePointerEvent({ point: { x: -20, y: 0 } }));
    const afterEnd = ctx.getElement('l-prio') as LineElement;
    expect(afterEnd.points).toHaveLength(3);
    expect(afterEnd.x + afterEnd.points[0][0]).toBeCloseTo(-20, 5);

    // Reset to original 3 points; overlap between interior (12,0) and seg 1 mid (24.5,0) at x=18 -> interior moves (stays 3 pts)
    const ctx2 = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [line]
      },
      selection: ['l-prio']
    });
    ctx2.getElementDefinition = type => elements.get(type);
    const hitInterior = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 18, y: 0 } }),
      ctx2
    );
    hitInterior?.move(createScenePointerEvent({ point: { x: 18, y: 40 } }));
    hitInterior?.up(createScenePointerEvent({ point: { x: 18, y: 40 } }));
    const afterInterior = ctx2.getElement('l-prio') as LineElement;
    expect(afterInterior.points).toHaveLength(3);
    expect(afterInterior.y + afterInterior.points[1][1]).toBeCloseTo(40, 5);

    // Segment 0 (length 12 < 24 at zoom 1) middle handle at (6, 0) is hidden and cannot be hit-dragged at (6, 0)
    //Wait: (6,0) is within 8px of start (0,0), so test a 18px segment (0,0)->(18,0) at (9, 0) (dist 9 > 8 from both ends!)
    const shortLine = lineElement.createDefault({
      id: 'l-short',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [18, 0]
      ],
      pathType: 'sharp'
    });
    const ctxShort = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [shortLine]
      },
      selection: ['l-short']
    });
    ctxShort.getElementDefinition = type => elements.get(type);
    // At zoom 1, seg is 18px < 24 -> middle handle hidden, dragging at (9,0) hits body (move) not middle bend
    const dragBody = tool.onPointerDown(
      createScenePointerEvent({ point: { x: 9, y: 0 } }),
      ctxShort
    );
    dragBody?.move(createScenePointerEvent({ point: { x: 9, y: 30 } }));
    dragBody?.up(createScenePointerEvent({ point: { x: 9, y: 30 } }));
    expect((ctxShort.getElement('l-short') as LineElement).points).toHaveLength(2);
    expect((ctxShort.getElement('l-short') as LineElement).y).toBeCloseTo(30, 5);
  });

  it('drags first, middle, and last elbow segments, keeps endpoints fixed with connecting pieces, merges collinear runs, and keeps route right-angled on endpoint moves', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const elbow = arrowElement.createDefault({
      id: 'e1',
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [200, 100]
      ],
      pathType: 'elbow',
      startBinding: { elementId: 's1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 's2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [elbow]
      },
      selection: ['e1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    const drag = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const g = tool.onPointerDown(createScenePointerEvent({ point: from }), ctx);
      g?.move(createScenePointerEvent({ point: to }));
      g?.up(createScenePointerEvent({ point: to }));
      return ctx.getElement('e1') as ArrowElement;
    };

    // Automatic route: (0,0)->(100,0)->(100,100)->(200,100)
    // 1. Drag first segment (50, 0) up to y=-40 -> start (0,0) stays, connecting vertical piece appears
    const afterFirst = drag({ x: 50, y: 0 }, { x: 50, y: -40 });
    expect(afterFirst.points.map(([px, py]) => [afterFirst.x + px, afterFirst.y + py])).toEqual([
      [0, 0],
      [0, -40],
      [100, -40],
      [100, 100],
      [200, 100]
    ]);

    // 2. Drag last segment (150, 100) down to y=140 -> end (200,100) stays, connecting vertical piece appears
    const afterLast = drag({ x: 150, y: 100 }, { x: 150, y: 140 });
    expect(afterLast.points.map(([px, py]) => [afterLast.x + px, afterLast.y + py])).toEqual([
      [0, 0],
      [0, -40],
      [100, -40],
      [100, 140],
      [200, 140],
      [200, 100]
    ]);

    // 3. Drag middle vertical segment (100, 50) right to x=140 -> shifts adjacent corners
    const afterMid = drag({ x: 100, y: 50 }, { x: 140, y: 50 });
    expect(afterMid.points.map(([px, py]) => [afterMid.x + px, afterMid.y + py])).toEqual([
      [0, 0],
      [0, -40],
      [140, -40],
      [140, 140],
      [200, 140],
      [200, 100]
    ]);

    // 4. Dragging start endpoint moves start to (10, -10) and keeps first piece vertical by moving corner (0,-40) -> (10,-40)
    const afterStartMove = drag({ x: 0, y: 0 }, { x: 10, y: -10 });
    expect(
      afterStartMove.points.map(([px, py]) => [afterStartMove.x + px, afterStartMove.y + py])
    ).toEqual([
      [10, -10],
      [10, -40],
      [140, -40],
      [140, 140],
      [200, 140],
      [200, 100]
    ]);

    // 5. Dragging first horizontal segment (75, -40) back within 6px of start.y=-10 merges collinear/zero-length pieces
    const afterMerge = drag({ x: 75, y: -40 }, { x: 75, y: -13 });
    expect(afterMerge.points.map(([px, py]) => [afterMerge.x + px, afterMerge.y + py])).toEqual([
      [10, -10],
      [140, -10],
      [140, 140],
      [200, 140],
      [200, 100]
    ]);
  });

  it('keeps bound N-point elbow right-angled on target drag, aims center-orbit ray along adjacent segment, and rotates 4-point non-elbow line via handle', () => {
    const elements = makeRegistry();
    const tool = createSelectTool({ elements });
    const r1 = rectangleElement.createDefault({ id: 'r1', x: 0, y: 100, width: 100, height: 60 });
    const r2 = rectangleElement.createDefault({ id: 'r2', x: 300, y: 100, width: 100, height: 60 });
    const elbowN = arrowElement.createDefault({
      id: 'e-bound',
      x: 106,
      y: 60,
      points: [
        [0, 70],
        [0, 0],
        [100, 0],
        [100, 120],
        [188, 120],
        [188, 70]
      ],
      pathType: 'elbow',
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
    });
    // Also a 3-pt sharp arrow bound at center [0.5, 0.5] to r2 -> ray must aim along adjacent segment points[1] -> points[2]
    const sharpCenterBound = arrowElement.createDefault({
      id: 's-bound',
      x: 100,
      y: 30,
      points: [
        [0, 0],
        [250, 0],
        [250, 70]
      ],
      pathType: 'sharp',
      endBinding: { elementId: 'r2', anchor: [0.5, 0.5], mode: 'orbit' }
    });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2, elbowN, sharpCenterBound]
      },
      selection: ['r1']
    });
    ctx.getElementDefinition = type => elements.get(type);

    // Drag r1 by (+20, +30) -> elbowN draft keeps first piece vertical by moving (106, 60) -> (126, 60)
    const dragR1 = tool.onPointerDown(createScenePointerEvent({ point: { x: 20, y: 100 } }), ctx);
    dragR1?.move(createScenePointerEvent({ point: { x: 40, y: 130 } }));
    const elbowDraft = ctx.getDraftElements()?.get('e-bound') as ArrowElement;
    expect(elbowDraft.points.map(([px, py]) => [elbowDraft.x + px, elbowDraft.y + py])).toEqual([
      [126, 160],
      [126, 60],
      [206, 60],
      [206, 180],
      [294, 180],
      [294, 130]
    ]);
    dragR1?.cancel();

    // Drag r2 by (+40, 0) -> center (390,130) aims toward adjacent point (350, 30) (top edge, not left edge toward (100,30))
    ctx.setSelection(['r2']);
    const dragR2 = tool.onPointerDown(createScenePointerEvent({ point: { x: 320, y: 100 } }), ctx);
    dragR2?.move(createScenePointerEvent({ point: { x: 360, y: 100 } }));
    const sharpDraft = ctx.getDraftElements()?.get('s-bound') as ArrowElement;
    expect(sharpDraft.x + sharpDraft.points[2][0]).toBeCloseTo(375.77, 2);
    expect(sharpDraft.y + sharpDraft.points[2][1]).toBeCloseTo(94.43, 2);
    dragR2?.cancel();

    // 4-point curved line shows rotation handle 20px above bounds and rotates all 4 points
    const curved4 = lineElement.createDefault({
      id: 'c4',
      x: 100,
      y: 100,
      pathType: 'curved',
      points: [
        [0, 0],
        [30, 0],
        [70, 80],
        [100, 80]
      ]
    });
    const ctxRot = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [curved4]
      },
      selection: ['c4']
    });
    ctxRot.getElementDefinition = type => elements.get(type);
    const bounds4 = lineElement.bounds(curved4);
    const rotHandlePt = { x: bounds4.x + bounds4.width / 2, y: bounds4.y - 20 };
    expect(tool.getCursor(createScenePointerEvent({ point: rotHandlePt }), ctxRot)).toBe('grab');
    const rotG = tool.onPointerDown(createScenePointerEvent({ point: rotHandlePt }), ctxRot);
    // Rotate +90deg clockwise (pointer right of center)
    const center4 = { x: bounds4.x + bounds4.width / 2, y: bounds4.y + bounds4.height / 2 };
    rotG?.move(createScenePointerEvent({ point: { x: center4.x + 50, y: center4.y } }));
    rotG?.up(createScenePointerEvent({ point: { x: center4.x + 50, y: center4.y } }));
    const rotated4 = ctxRot.getElement('c4') as LineElement;
    expect(rotated4.angle).toBe(0);
    expect(rotated4.points).toHaveLength(4);
  });
});
