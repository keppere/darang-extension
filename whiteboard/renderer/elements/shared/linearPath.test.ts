import { describe, expect, it } from 'vitest';
import {
  distanceBetween,
  distanceToSegment,
  pointFromTuple
} from '@ext/whiteboard/renderer/core/geometry';
import {
  computeCurvedCubicSegments,
  getLinearEndpointTangents,
  getLinearMiddleHandlesLocal,
  getLinearPathBounds,
  getRenderedLinearPoints,
  polylineTotalLength,
  resolveLinearPathType
} from './linearPath';

describe('linearPath geometry helper', () => {
  it('treats missing pathType as sharp and keeps sharp polylines verbatim', () => {
    expect(resolveLinearPathType({})).toBe('sharp');
    expect(resolveLinearPathType({ pathType: 'curved' })).toBe('curved');

    const pts = getRenderedLinearPoints({
      points: [
        [0, 0],
        [50, 40],
        [100, 0]
      ]
    });
    expect(pts).toEqual([
      [0, 0],
      [50, 40],
      [100, 0]
    ]);
  });

  it('keeps 2-point curved straight and passes 3-point curved smoothly through asymmetric bends', () => {
    expect(
      getRenderedLinearPoints({
        pathType: 'curved',
        points: [
          [0, 0],
          [120, 40]
        ]
      })
    ).toEqual([
      [0, 0],
      [120, 40]
    ]);

    // Asymmetric bend close to start (10px from start, 190px from end)
    const bend = [10, 40] as [number, number];
    const el = {
      pathType: 'curved' as const,
      points: [[0, 0], bend, [200, 0]] as [number, number][]
    };
    const cubics = computeCurvedCubicSegments(el.points);
    expect(cubics).toHaveLength(2);
    expect(cubics[0].start).toEqual({ x: 0, y: 0 });
    expect(cubics[0].end).toEqual({ x: 10, y: 40 });
    expect(cubics[1].start).toEqual({ x: 10, y: 40 });
    expect(cubics[1].end).toEqual({ x: 200, y: 0 });

    const sampled = getRenderedLinearPoints(el);
    expect(sampled.length).toBeGreaterThan(10);
    // Passes exactly through bend point
    expect(sampled.some(([px, py]) => Math.hypot(px - bend[0], py - bend[1]) < 1e-6)).toBe(true);
    // No loops, hooks, or wild overshoot
    for (const [px, py] of sampled) {
      expect(px).toBeGreaterThanOrEqual(-5);
      expect(px).toBeLessThanOrEqual(205);
      expect(py).toBeGreaterThanOrEqual(-5);
      expect(py).toBeLessThanOrEqual(50);
    }

    // Bounds contain the entire curve (including any cubic bulge past point y=40)
    const bounds = getLinearPathBounds({ x: 100, y: 200, width: 200, height: 40, angle: 0, ...el });
    for (const [px, py] of sampled) {
      expect(100 + px).toBeGreaterThanOrEqual(bounds.x - 1e-9);
      expect(100 + px).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-9);
      expect(200 + py).toBeGreaterThanOrEqual(bounds.y - 1e-9);
      expect(200 + py).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-9);
    }
    expect(bounds.height).toBeGreaterThan(40);
  });

  it('routes 2-point and 3-point elbow paths from bound sides and dominant axis', () => {
    // Both horizontal -> H-V-H halfway
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [100, 60]
        ],
        startBinding: { elementId: 'a', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
        endBinding: { elementId: 'b', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
      })
    ).toEqual([
      [0, 0],
      [50, 0],
      [50, 60],
      [100, 60]
    ]);

    // Both vertical -> V-H-V halfway
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [100, 60]
        ],
        startBinding: { elementId: 'a', anchor: [0.5, 1], mode: 'orbit', axis: 'vertical' },
        endBinding: { elementId: 'b', anchor: [0.5, 0], mode: 'orbit', axis: 'vertical' }
      })
    ).toEqual([
      [0, 0],
      [0, 30],
      [100, 30],
      [100, 60]
    ]);

    // Mixed horizontal -> vertical gives single corner (L)
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [100, 60]
        ],
        startBinding: { elementId: 'a', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
        endBinding: { elementId: 'b', anchor: [0.5, 0], mode: 'orbit', axis: 'vertical' }
      })
    ).toEqual([
      [0, 0],
      [100, 0],
      [100, 60]
    ]);

    // Without binding axis, uses dominant axis of chord (here dy=80 > dx=30 -> vertical)
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [30, 80]
        ]
      })
    ).toEqual([
      [0, 0],
      [0, 40],
      [30, 40],
      [30, 80]
    ]);

    // With 3+ points: orthogonal route passes through points, turning relative to previous piece and respecting binding axes
    const bentElbow = {
      pathType: 'elbow' as const,
      points: [
        [0, 0],
        [80, 25],
        [100, 60]
      ] as [number, number][],
      startBinding: {
        elementId: 'a',
        anchor: [1, 0.5] as [number, number],
        mode: 'orbit' as const,
        axis: 'horizontal' as const
      },
      endBinding: {
        elementId: 'b',
        anchor: [0.5, 0] as [number, number],
        mode: 'orbit' as const,
        axis: 'vertical' as const
      }
    };
    expect(getRenderedLinearPoints(bentElbow)).toEqual([
      [0, 0],
      [80, 0],
      [80, 25],
      [100, 25],
      [100, 60]
    ]);
    expect(getLinearMiddleHandlesLocal(bentElbow)).toEqual([
      { segmentIndex: 0, point: { x: 40, y: 0 }, segmentLength: 80 },
      { segmentIndex: 1, point: { x: 80, y: 12.5 }, segmentLength: 25 },
      { segmentIndex: 2, point: { x: 90, y: 25 }, segmentLength: 20 },
      { segmentIndex: 3, point: { x: 100, y: 42.5 }, segmentLength: 35 }
    ]);

    // Drops collinear/zero-length segments when aligned
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [100, 0]
        ],
        startBinding: { elementId: 'a', anchor: [1, 0.5], mode: 'orbit', axis: 'horizontal' },
        endBinding: { elementId: 'b', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
      })
    ).toEqual([
      [0, 0],
      [100, 0]
    ]);
  });

  it('handles degenerate coincident points cleanly across all path types', () => {
    for (const pathType of ['sharp', 'curved', 'elbow'] as const) {
      const rendered = getRenderedLinearPoints({
        pathType,
        points: [
          [20, 30],
          [20, 30],
          [20, 30]
        ]
      });
      expect(rendered).toEqual([[20, 30]]);
      const tangents = getLinearEndpointTangents({
        pathType,
        points: [
          [20, 30],
          [20, 30]
        ]
      });
      expect(tangents.totalLength).toBe(0);
      expect(tangents.start).toBeNull();
      expect(tangents.end).toBeNull();
    }
  });

  it('computes tangent directions and whole path length for curved and elbow arrowheads', () => {
    const curved = {
      pathType: 'curved' as const,
      points: [
        [0, 0],
        [50, 40],
        [100, 0]
      ] as [number, number][]
    };
    const tangents = getLinearEndpointTangents(curved);
    expect(tangents.totalLength).toBeGreaterThan(100);
    expect(tangents.totalLength).toBeCloseTo(
      polylineTotalLength(getRenderedLinearPoints(curved)),
      6
    );
    expect(tangents.start).not.toBeNull();
    expect(tangents.end).not.toBeNull();
    if (tangents.end) {
      // End tangent points down-right toward (100, 0)
      const dx = tangents.end.tip.x - tangents.end.adjacent.x;
      const dy = tangents.end.tip.y - tangents.end.adjacent.y;
      expect(dx).toBeGreaterThan(0);
      expect(dy).toBeLessThan(0);
      // Matches the tangent of the sampled polyline's last points
      const sampled = getRenderedLinearPoints(curved);
      const pPrev = pointFromTuple(sampled[sampled.length - 2]);
      const pEnd = pointFromTuple(sampled[sampled.length - 1]);
      expect(distanceBetween(pPrev, pEnd)).toBeGreaterThan(0);
      expect(distanceToSegment(tangents.end.adjacent, tangents.end.tip, pPrev)).toBeLessThan(2);
    }
  });

  it('routes 4+ point elbows orthogonally without collinear or zero-length pieces and places curved middle handles on the curve', () => {
    // 4 unaligned points without bindings: starts along dominant axis (dx=60 > dy=20 -> horizontal),
    // then turns at each intermediate point and simplifies collinear runs.
    const multiElbow = {
      pathType: 'elbow' as const,
      points: [
        [0, 0],
        [60, 20],
        [60, 80],
        [140, 120]
      ] as [number, number][]
    };
    const rendered = getRenderedLinearPoints(multiElbow);
    expect(rendered).toEqual([
      [0, 0],
      [60, 0],
      [60, 80],
      [140, 80],
      [140, 120]
    ]);
    for (let i = 0; i < rendered.length - 1; i += 1) {
      const dx = Math.abs(rendered[i + 1][0] - rendered[i][0]);
      const dy = Math.abs(rendered[i + 1][1] - rendered[i][1]);
      expect(dx === 0 || dy === 0).toBe(true);
      expect(dx + dy).toBeGreaterThan(0);
    }
    for (let i = 0; i + 2 < rendered.length; i += 1) {
      const sameX =
        rendered[i][0] === rendered[i + 1][0] && rendered[i + 1][0] === rendered[i + 2][0];
      const sameY =
        rendered[i][1] === rendered[i + 1][1] && rendered[i + 1][1] === rendered[i + 2][1];
      expect(sameX || sameY).toBe(false);
    }

    // Collinear foldback & duplicates simplify cleanly
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [50, 0],
          [50, 0],
          [20, 0],
          [100, 0]
        ]
      })
    ).toEqual([
      [0, 0],
      [100, 0]
    ]);

    // Respects endBinding.axis on the last segment when start is aligned
    expect(
      getRenderedLinearPoints({
        pathType: 'elbow',
        points: [
          [0, 0],
          [0, 40],
          [100, 80]
        ],
        endBinding: { elementId: 'e1', anchor: [0, 0.5], mode: 'orbit', axis: 'horizontal' }
      })
    ).toEqual([
      [0, 0],
      [0, 80],
      [100, 80]
    ]);

    // Curved 4-point middle handles sit on the sampled curve itself, not on the straight chord
    const curved4 = {
      pathType: 'curved' as const,
      points: [
        [0, 0],
        [60, 50],
        [140, 50],
        [200, 0]
      ] as [number, number][]
    };
    const curvedMids = getLinearMiddleHandlesLocal(curved4);
    expect(curvedMids).toHaveLength(3);
    const sampledCurve = getRenderedLinearPoints(curved4);
    for (const handle of curvedMids) {
      const minDist = sampledCurve.slice(0, -1).reduce((best, pt, idx) => {
        const d = distanceToSegment(
          handle.point,
          pointFromTuple(pt),
          pointFromTuple(sampledCurve[idx + 1])
        );
        return Math.min(best, d);
      }, Infinity);
      expect(minDist).toBeLessThan(0.5);
    }
    // Middle segment handle sits off the straight chord between [60,50] and [140,50]
    expect(
      distanceToSegment(curvedMids[1].point, { x: 60, y: 50 }, { x: 140, y: 50 })
    ).toBeGreaterThan(1);
  });
});
