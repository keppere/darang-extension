import type { DrawElement, PointTuple } from '@ext/whiteboard/shared/format';
import { distanceToSegment, pointFromTuple } from '@ext/whiteboard/renderer/core/geometry';
import { normalizePointsToOrigin } from '../shared/linear';

export interface SimplifiedStroke {
  points: PointTuple[];
  pressures?: number[];
}

/**
 * Iterative Ramer-Douglas-Peucker simplification for finished freehand pen strokes.
 * Preserves matching `pressures` entries when provided and keeps endpoints intact.
 */
export function simplifyStrokePoints(
  points: readonly PointTuple[],
  pressures?: readonly number[],
  tolerance = 0.5
): SimplifiedStroke {
  const hasPressures = pressures !== undefined && pressures.length === points.length;
  const cloneResult = (): SimplifiedStroke => ({
    points: points.map(([x, y]) => [x, y]),
    ...(hasPressures ? { pressures: [...pressures] } : {})
  });

  if (points.length <= 2 || tolerance <= 0) {
    return cloneResult();
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const pair = stack.pop();
    if (!pair) break;
    const [start, end] = pair;
    if (end - start <= 1) continue;

    const a = pointFromTuple(points[start]);
    const b = pointFromTuple(points[end]);
    let maxDist = -1;
    let maxIndex = -1;

    for (let i = start + 1; i < end; i += 1) {
      const d = distanceToSegment(pointFromTuple(points[i]), a, b);
      if (d > maxDist) {
        maxDist = d;
        maxIndex = i;
      }
    }

    if (maxDist > tolerance && maxIndex !== -1) {
      keep[maxIndex] = 1;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }

  const nextPoints: PointTuple[] = [];
  const nextPressures: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (!keep[i]) continue;
    nextPoints.push([points[i][0], points[i][1]]);
    if (hasPressures) {
      nextPressures.push(pressures[i]);
    }
  }

  return {
    points: nextPoints,
    ...(hasPressures ? { pressures: nextPressures } : {})
  };
}

/** Return an immutable copy of `el` with simplified stroke points and re-normalised bounds. */
export function simplifyDrawElement(el: DrawElement, tolerance = 0.5): DrawElement {
  const simplified = simplifyStrokePoints(el.points, el.pressures, tolerance);
  const normalized = normalizePointsToOrigin({ x: el.x, y: el.y }, simplified.points);
  return {
    ...el,
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
    points: normalized.points,
    ...(simplified.pressures !== undefined ? { pressures: simplified.pressures } : {})
  };
}
