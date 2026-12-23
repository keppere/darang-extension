import { describe, expect, it } from 'vitest';
import { rotatePoint, type Point } from './geometry';
import { recognizeShape, type RecognizedShape } from './shapeRecognition';

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function samplePolygonStroke(
  vertices: readonly Point[],
  options: {
    seed: number;
    jitterPx?: number;
    pointsPerEdge?: number;
    startOffset?: number;
    reverse?: boolean;
    gapFraction?: number;
    overshootFraction?: number;
  }
): Point[] {
  const rng = createRng(options.seed);
  const jitter = options.jitterPx ?? 2.5;
  const ptsPerEdge = options.pointsPerEdge ?? 18;
  const ordered = options.reverse ? [...vertices].reverse() : [...vertices];
  const n = ordered.length;
  const raw: Point[] = [];

  for (let e = 0; e < n; e += 1) {
    const a = ordered[e];
    const b = ordered[(e + 1) % n];
    // Uneven parameter spacing to simulate variable pointer velocity.
    const ts: number[] = [0];
    for (let k = 1; k < ptsPerEdge; k += 1) {
      const base = k / ptsPerEdge;
      const u = Math.max(0.01, Math.min(0.99, base + (rng() - 0.5) * (0.45 / ptsPerEdge)));
      ts.push(u);
    }
    ts.sort((x, y) => x - y);
    for (const t of ts) {
      raw.push({
        x: a.x + (b.x - a.x) * t + (rng() - 0.5) * 2 * jitter,
        y: a.y + (b.y - a.y) * t + (rng() - 0.5) * 2 * jitter
      });
    }
  }

  const offset = Math.floor(((options.startOffset ?? 0) % 1) * raw.length);
  const rotated = [...raw.slice(offset), ...raw.slice(0, offset)];
  const gapCount = Math.floor((options.gapFraction ?? 0) * rotated.length);
  const overshootCount = Math.floor((options.overshootFraction ?? 0) * rotated.length);

  if (gapCount > 0) {
    return rotated.slice(0, Math.max(4, rotated.length - gapCount));
  }
  const closed = [...rotated, { ...rotated[0] }];
  for (let i = 1; i <= overshootCount; i += 1) {
    closed.push({ ...rotated[i % rotated.length] });
  }
  return closed;
}

function sampleEllipseStroke(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angle: number,
  options: {
    seed: number;
    jitterPx?: number;
    count?: number;
    startAngle?: number;
    reverse?: boolean;
    gapFraction?: number;
    overshootFraction?: number;
  }
): Point[] {
  const rng = createRng(options.seed);
  const jitter = options.jitterPx ?? 2.5;
  const count = options.count ?? 68;
  const startTheta = options.startAngle ?? 0;
  const dir = options.reverse ? -1 : 1;
  const span = 1 - (options.gapFraction ?? 0) + (options.overshootFraction ?? 0);
  const totalSamples = Math.max(8, Math.round(count * span));
  const pts: Point[] = [];

  for (let i = 0; i <= totalSamples; i += 1) {
    const progress = (i / totalSamples) * span;
    const jitterTheta = progress + (rng() - 0.5) * 0.015;
    const theta = startTheta + dir * jitterTheta * Math.PI * 2;
    const unrot: Point = {
      x: cx + rx * Math.cos(theta) + (rng() - 0.5) * 2 * jitter,
      y: cy + ry * Math.sin(theta) + (rng() - 0.5) * 2 * jitter
    };
    pts.push(rotatePoint(unrot, { x: cx, y: cy }, angle));
  }
  return pts;
}

function sampleOpenPolyline(
  anchors: readonly Point[],
  seed: number,
  jitterPx = 1.5,
  ptsPerSeg = 22
): Point[] {
  const rng = createRng(seed);
  const pts: Point[] = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const a = anchors[s];
    const b = anchors[s + 1];
    const count = s === anchors.length - 2 ? ptsPerSeg + 1 : ptsPerSeg;
    for (let i = 0; i < count; i += 1) {
      const t = i / ptsPerSeg;
      pts.push({
        x: a.x + (b.x - a.x) * t + (rng() - 0.5) * 2 * jitterPx,
        y: a.y + (b.y - a.y) * t + (rng() - 0.5) * 2 * jitterPx
      });
    }
  }
  return pts;
}

function sampleArcStroke(
  start: Point,
  mid: Point,
  end: Point,
  seed: number,
  jitterPx = 1.5,
  count = 48
): Point[] {
  const rng = createRng(seed);
  const cp: Point = {
    x: 2 * mid.x - 0.5 * (start.x + end.x),
    y: 2 * mid.y - 0.5 * (start.y + end.y)
  };
  const pts: Point[] = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const mt = 1 - t;
    const edgeJitter = i === 0 || i === count ? 0 : (rng() - 0.5) * 2 * jitterPx;
    pts.push({
      x: mt * mt * start.x + 2 * mt * t * cp.x + t * t * end.x + edgeJitter,
      y: mt * mt * start.y + 2 * mt * t * cp.y + t * t * end.y + edgeJitter
    });
  }
  return pts;
}

function sampleArrowStroke(
  start: Point,
  tip: Point,
  headLen: number,
  seed: number,
  jitterPx = 1.2,
  mode: 'retrace' | 'v-across' = 'retrace'
): Point[] {
  const dx = tip.x - start.x;
  const dy = tip.y - start.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const back = headLen * 0.82;
  const spread = headLen * 0.58;
  const wing1: Point = { x: tip.x - ux * back + px * spread, y: tip.y - uy * back + py * spread };
  const wing2: Point = { x: tip.x - ux * back - px * spread, y: tip.y - uy * back - py * spread };

  if (mode === 'retrace') {
    return sampleOpenPolyline([start, tip, wing1, tip, wing2], seed, jitterPx, 12);
  }
  return sampleOpenPolyline([start, tip, wing1, wing2], seed, jitterPx, 12);
}

describe('recognizeShape', () => {
  it('achieves high seeded pass rates across every shape class and rejects negatives', () => {
    const stats: Record<string, { passed: number; total: number }> = {
      rectangle: { passed: 0, total: 0 },
      ellipse: { passed: 0, total: 0 },
      diamond: { passed: 0, total: 0 },
      triangle: { passed: 0, total: 0 },
      line: { passed: 0, total: 0 },
      'bent-sharp': { passed: 0, total: 0 },
      'bent-curved': { passed: 0, total: 0 },
      arrow: { passed: 0, total: 0 },
      negative: { passed: 0, total: 0 }
    };

    const record = (bucket: string, ok: boolean): void => {
      stats[bucket].total += 1;
      if (ok) stats[bucket].passed += 1;
    };

    const sizes: Array<[number, number]> = [
      [80, 80],
      [140, 80],
      [90, 180],
      [220, 110]
    ];
    const rotations = [0, 0.35, -0.42, 0.05];

    // 1. Rectangles (axis-aligned & rotated, both directions, start offsets, gaps & overshoots)
    let seed = 1000;
    for (const [w, h] of sizes) {
      for (const angle of rotations) {
        for (const reverse of [false, true]) {
          seed += 1;
          const center = { x: 200, y: 200 };
          const baseVerts: Point[] = [
            { x: center.x - w / 2, y: center.y - h / 2 },
            { x: center.x + w / 2, y: center.y - h / 2 },
            { x: center.x + w / 2, y: center.y + h / 2 },
            { x: center.x - w / 2, y: center.y + h / 2 }
          ].map(v => rotatePoint(v, center, angle));

          const stroke = samplePolygonStroke(baseVerts, {
            seed,
            jitterPx: 2.5,
            startOffset: (seed % 4) * 0.23,
            reverse,
            gapFraction: seed % 3 === 0 ? 0.07 : 0,
            overshootFraction: seed % 3 === 1 ? 0.12 : 0
          });
          const res = recognizeShape(stroke, 1);
          record('rectangle', res.kind === 'rectangle');
        }
      }
    }

    // 2. Ellipses & Circles
    for (const [w, h] of sizes) {
      for (const angle of [0, 0.4, -0.35, 0.06]) {
        for (const reverse of [false, true]) {
          seed += 1;
          const stroke = sampleEllipseStroke(180, 180, w / 2, h / 2, angle, {
            seed,
            jitterPx: 2.5,
            startAngle: (seed % 5) * 1.1,
            reverse,
            gapFraction: seed % 3 === 0 ? 0.08 : 0,
            overshootFraction: seed % 3 === 1 ? 0.14 : 0
          });
          const res = recognizeShape(stroke, 1);
          record('ellipse', res.kind === 'ellipse');
        }
      }
    }

    // 3. Diamonds
    for (const [w, h] of sizes) {
      for (const angle of [0, 0.06, -0.05, 0.25]) {
        for (const reverse of [false, true]) {
          seed += 1;
          const center = { x: 150, y: 150 };
          const verts: Point[] = [
            { x: center.x, y: center.y - h / 2 },
            { x: center.x + w / 2, y: center.y },
            { x: center.x, y: center.y + h / 2 },
            { x: center.x - w / 2, y: center.y }
          ].map(v => rotatePoint(v, center, angle));
          const stroke = samplePolygonStroke(verts, {
            seed,
            jitterPx: 2.2,
            startOffset: (seed % 4) * 0.21,
            reverse,
            gapFraction: seed % 4 === 0 ? 0.06 : 0,
            overshootFraction: seed % 4 === 1 ? 0.1 : 0
          });
          const res = recognizeShape(stroke, 1);
          record('diamond', res.kind === 'diamond');
        }
      }
    }

    // 4. Triangles in arbitrary orientations
    const triAngles = [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.45, -0.8, 2.1];
    for (const [w, h] of [
      [100, 90],
      [140, 110],
      [120, 150]
    ]) {
      for (const angle of triAngles) {
        for (const reverse of [false, true]) {
          seed += 1;
          const center = { x: 200, y: 200 };
          const verts: Point[] = [
            { x: center.x, y: center.y - h / 2 },
            { x: center.x + w / 2, y: center.y + h / 2 },
            { x: center.x - w / 2, y: center.y + h / 2 }
          ].map(v => rotatePoint(v, center, angle));
          const stroke = samplePolygonStroke(verts, {
            seed,
            jitterPx: 2.0,
            startOffset: (seed % 3) * 0.31,
            reverse,
            gapFraction: seed % 4 === 0 ? 0.06 : 0,
            overshootFraction: seed % 4 === 1 ? 0.1 : 0
          });
          const res = recognizeShape(stroke, 1);
          record('triangle', res.kind === 'triangle');
        }
      }
    }

    // 5. Straight lines
    for (const len of [40, 100, 220, 340]) {
      for (const theta of [0, 0.04, Math.PI / 2, 0.7, -0.5, 2.4, -2.1]) {
        seed += 1;
        const start = { x: 100, y: 100 };
        const end = { x: 100 + len * Math.cos(theta), y: 100 + len * Math.sin(theta) };
        const stroke = sampleOpenPolyline([start, end], seed, 1.5, 24);
        const res = recognizeShape(stroke, 1);
        record('line', res.kind === 'line' && res.points.length === 2 && res.pathType === 'sharp');
      }
    }

    // 6. Sharp bent lines (1 corner)
    const bentCases: Array<[Point, Point, Point]> = [
      [
        { x: 50, y: 50 },
        { x: 180, y: 50 },
        { x: 180, y: 170 }
      ],
      [
        { x: 50, y: 180 },
        { x: 130, y: 60 },
        { x: 220, y: 170 }
      ],
      [
        { x: 200, y: 40 },
        { x: 90, y: 110 },
        { x: 210, y: 190 }
      ],
      [
        { x: 40, y: 80 },
        { x: 100, y: 150 },
        { x: 210, y: 60 }
      ]
    ];
    for (const [a, b, c] of bentCases) {
      for (const reverse of [false, true]) {
        for (let rep = 0; rep < 3; rep += 1) {
          seed += 1;
          const pts = reverse ? [c, b, a] : [a, b, c];
          const stroke = sampleOpenPolyline(pts, seed, 1.5, 22);
          const res = recognizeShape(stroke, 1);
          record(
            'bent-sharp',
            res.kind === 'line' && res.points.length === 3 && res.pathType === 'sharp'
          );
        }
      }
    }

    // 7. Smooth curved arcs
    const arcCases: Array<[Point, Point, Point]> = [
      [
        { x: 40, y: 140 },
        { x: 130, y: 50 },
        { x: 220, y: 140 }
      ],
      [
        { x: 60, y: 50 },
        { x: 170, y: 110 },
        { x: 140, y: 220 }
      ],
      [
        { x: 240, y: 60 },
        { x: 130, y: 130 },
        { x: 60, y: 200 }
      ],
      [
        { x: 40, y: 100 },
        { x: 140, y: 70 },
        { x: 240, y: 100 }
      ]
    ];
    for (const [a, m, b] of arcCases) {
      for (const reverse of [false, true]) {
        for (let rep = 0; rep < 3; rep += 1) {
          seed += 1;
          const pts = reverse ? [b, m, a] : [a, m, b];
          const stroke = sampleArcStroke(pts[0], pts[1], pts[2], seed, 1.4, 48);
          const res = recognizeShape(stroke, 1);
          record(
            'bent-curved',
            res.kind === 'line' && res.points.length === 3 && res.pathType === 'curved'
          );
        }
      }
    }

    // 8. Arrows (shaft + V-head in one stroke)
    for (const theta of [0, 0.03, Math.PI / 2, -Math.PI / 2, 0.65, -2.3]) {
      for (const len of [90, 180]) {
        for (const mode of ['retrace', 'v-across'] as const) {
          seed += 1;
          const start = { x: 100, y: 100 };
          const tip = { x: 100 + len * Math.cos(theta), y: 100 + len * Math.sin(theta) };
          const stroke = sampleArrowStroke(start, tip, 18, seed, 1.0, mode);
          const res = recognizeShape(stroke, 1);
          record('arrow', res.kind === 'arrow');
        }
      }
    }

    // 9. Negatives (must stay freehand)
    const negatives: Point[][] = [];
    // Tiny strokes
    negatives.push([
      { x: 10, y: 10 },
      { x: 15, y: 13 }
    ]);
    negatives.push([
      { x: 10, y: 10 },
      { x: 18, y: 12 },
      { x: 14, y: 19 }
    ]);

    // Half-circle must NEVER become an ellipse/circle (either curved arc or freehand is fine).
    const halfCircle = Array.from({ length: 36 }, (_, i) => {
      const t = (i / 35) * Math.PI;
      return { x: 100 + 60 * Math.cos(t), y: 100 + 60 * Math.sin(t) };
    });
    expect(recognizeShape(halfCircle, 1).kind).not.toBe('ellipse');

    // 270-degree open arc (must NOT become ellipse or curved line)
    negatives.push(
      Array.from({ length: 48 }, (_, i) => {
        const t = (i / 47) * Math.PI * 1.5;
        return { x: 100 + 60 * Math.cos(t), y: 100 + 60 * Math.sin(t) };
      })
    );

    // S-curve
    negatives.push(
      Array.from({ length: 48 }, (_, i) => {
        const t = i / 47;
        return { x: 40 + t * 200, y: 120 + Math.sin(t * Math.PI * 2) * 45 };
      })
    );

    // Spiral
    negatives.push(
      Array.from({ length: 90 }, (_, i) => {
        const t = (i / 89) * Math.PI * 5;
        const r = 10 + t * 6;
        return { x: 200 + r * Math.cos(t), y: 200 + r * Math.sin(t) };
      })
    );

    // Scribble / zig-zag
    negatives.push(
      Array.from({ length: 40 }, (_, i) => ({
        x: 40 + i * 6,
        y: 100 + (i % 2 === 0 ? -35 : 35)
      }))
    );

    // Letter 'e'-like loop with crossbar
    negatives.push([
      { x: 80, y: 110 },
      { x: 150, y: 110 },
      { x: 150, y: 80 },
      { x: 120, y: 60 },
      { x: 85, y: 80 },
      { x: 85, y: 140 },
      { x: 145, y: 145 }
    ]);

    // Letter 'W'
    negatives.push(
      sampleOpenPolyline(
        [
          { x: 40, y: 50 },
          { x: 75, y: 150 },
          { x: 110, y: 80 },
          { x: 145, y: 150 },
          { x: 180, y: 50 }
        ],
        777,
        1.0,
        10
      )
    );

    // 3-sided open box
    negatives.push(
      sampleOpenPolyline(
        [
          { x: 50, y: 50 },
          { x: 170, y: 50 },
          { x: 170, y: 160 },
          { x: 50, y: 160 }
        ],
        888,
        1.0,
        16
      )
    );

    for (const neg of negatives) {
      const res = recognizeShape(neg, 1);
      record('negative', res.kind === 'freehand');
    }

    const summary = Object.entries(stats)
      .map(([k, v]) => `${k}: ${v.passed}/${v.total} (${Math.round((v.passed / v.total) * 100)}%)`)
      .join(', ');
    // Ensure every class exceeds 90% pass rate and negatives have 0 false positives.
    for (const [key, { passed, total }] of Object.entries(stats)) {
      if (key === 'negative') {
        expect(passed, `False positive in negatives (${summary})`).toBe(total);
      } else {
        expect(passed / total, `Low pass rate for ${key} (${summary})`).toBeGreaterThanOrEqual(0.9);
      }
    }
  });

  it('snaps closed angles within 8 deg to 0, aspect ratios within 10% to equal, and line angles within 5 deg', () => {
    // 6-degree rotated near-square (100x95 -> 5% difference <= 10%) -> angle 0, equal width/height
    const angle = (6 * Math.PI) / 180;
    const center = { x: 150, y: 150 };
    const rectVerts = [
      { x: 100, y: 102.5 },
      { x: 200, y: 102.5 },
      { x: 200, y: 197.5 },
      { x: 100, y: 197.5 }
    ].map(v => rotatePoint(v, center, angle));
    const rectRes = recognizeShape(samplePolygonStroke(rectVerts, { seed: 42, jitterPx: 0.4 }), 1);
    expect(rectRes.kind).toBe('rectangle');
    if (rectRes.kind === 'rectangle') {
      expect(rectRes.angle).toBe(0);
      expect(rectRes.width).toBeCloseTo(rectRes.height, 4);
    }

    // Near-circle (rx=50, ry=47 -> 6% difference) tilted 5 deg -> circle with angle 0
    const circleStroke = sampleEllipseStroke(200, 200, 50, 47, (5 * Math.PI) / 180, {
      seed: 43,
      jitterPx: 0.4
    });
    const circleRes = recognizeShape(circleStroke, 1);
    expect(circleRes.kind).toBe('ellipse');
    if (circleRes.kind === 'ellipse') {
      expect(circleRes.angle).toBe(0);
      expect(circleRes.width).toBeCloseTo(circleRes.height, 4);
    }

    // 2:1 rectangle rotated 30 deg keeps its rotation and aspect ratio
    const rotAngle = (30 * Math.PI) / 180;
    const rotVerts = [
      { x: 100, y: 160 },
      { x: 260, y: 160 },
      { x: 260, y: 240 },
      { x: 100, y: 240 }
    ].map(v => rotatePoint(v, { x: 180, y: 200 }, rotAngle));
    const rotRes = recognizeShape(samplePolygonStroke(rotVerts, { seed: 44, jitterPx: 0.8 }), 1);
    expect(rotRes.kind).toBe('rectangle');
    if (rotRes.kind === 'rectangle') {
      expect(rotRes.angle).toBeCloseTo(rotAngle, 1);
      expect(rotRes.width).toBeGreaterThan(rotRes.height * 1.7);
    }

    // Line within 3 deg of horizontal snaps cleanly
    const horizStroke = sampleOpenPolyline(
      [
        { x: 20, y: 100 },
        { x: 220, y: 109 }
      ],
      45,
      0.5
    );
    const horizRes = recognizeShape(horizStroke, 1);
    expect(horizRes.kind).toBe('line');
    if (horizRes.kind === 'line') {
      expect(horizRes.points).toHaveLength(2);
      expect(horizRes.points[1].y).toBe(horizRes.points[0].y);
    }
  });

  it('recognises upright equilateral triangles with angle 0 and rotated triangles in any orientation', () => {
    const h = 100 * Math.sin(Math.PI / 3);
    const uprightVerts: Point[] = [
      { x: 150, y: 100 },
      { x: 200, y: 100 + h },
      { x: 100, y: 100 + h }
    ];
    const uprightRes = recognizeShape(
      samplePolygonStroke(uprightVerts, { seed: 51, jitterPx: 0.5 }),
      1
    );
    expect(uprightRes.kind).toBe('triangle');
    if (uprightRes.kind === 'triangle') {
      expect(uprightRes.angle).toBe(0);
    }

    // Apex pointing right (+90 deg)
    const rightCenter = { x: 200, y: 200 };
    const rightVerts = [
      { x: 200, y: 140 },
      { x: 250, y: 260 },
      { x: 150, y: 260 }
    ].map(v => rotatePoint(v, rightCenter, Math.PI / 2));
    const rightRes = recognizeShape(
      samplePolygonStroke(rightVerts, { seed: 52, jitterPx: 0.5 }),
      1
    );
    expect(rightRes.kind).toBe('triangle');
    if (rightRes.kind === 'triangle') {
      expect(Math.abs(rightRes.angle)).toBeCloseTo(Math.PI / 2, 1);
    }
  });

  it('respects zoom for screen-space tolerances and is fast and deterministic for thousands of points', () => {
    // A stroke spanning 6 scene units is tiny at zoom=1 (< 16px) -> freehand,
    // but large at zoom=10 (60px) -> recognized as rectangle.
    const smallVerts: Point[] = [
      { x: 0, y: 0 },
      { x: 6, y: 0 },
      { x: 6, y: 6 },
      { x: 0, y: 6 }
    ];
    const smallStroke = samplePolygonStroke(smallVerts, { seed: 61, jitterPx: 0.05 });
    expect(recognizeShape(smallStroke, 1).kind).toBe('freehand');
    expect(recognizeShape(smallStroke, 10).kind).toBe('rectangle');

    // 4000-point dense stroke runs fast and deterministically
    const dense = sampleEllipseStroke(200, 200, 120, 80, 0.2, {
      seed: 99,
      count: 4000,
      jitterPx: 1.5
    });
    const t0 = performance.now();
    const first: RecognizedShape = recognizeShape(dense, 1);
    const second: RecognizedShape = recognizeShape(dense, 1);
    const elapsedMs = performance.now() - t0;

    expect(first.kind).toBe('ellipse');
    expect(first).toEqual(second);
    expect(elapsedMs).toBeLessThan(100);
  });
});
