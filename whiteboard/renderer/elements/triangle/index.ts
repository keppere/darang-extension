import type { CornerStyle, TriangleElement } from '@ext/whiteboard/shared/format';
import { parseTriangleElement } from '@ext/whiteboard/shared/parse';
import type { PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import {
  distanceBetween,
  distanceToSegment,
  type Point
} from '@ext/whiteboard/renderer/core/geometry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { drawClosedShape } from '../shared/roughDraw';
import {
  BOUND_TEXT_PADDING,
  cleanZero,
  createBaseFields,
  distanceToQuadraticBezier,
  getCornerRadius,
  getElementBoxBounds,
  pathCommandsToSvgPath,
  resizeSimpleBoxShape,
  worldToElementLocal
} from '../shared/shapeHelpers';

const ROUNDED_CORNER_SAMPLES = 6;

interface RoundedTriangleCorner {
  pIn: Point;
  vertex: Point;
  pOut: Point;
}

function getTriangleVertices(width: number, height: number): [Point, Point, Point] {
  return [
    { x: width / 2, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ];
}

function getTriangleCornerInset(width: number, height: number, corners: CornerStyle): number {
  if (corners === 'sharp' || width <= 0 || height <= 0) return 0;
  const sideLen = Math.hypot(width / 2, height);
  const minEdge = Math.min(width, sideLen);
  return getCornerRadius(minEdge, corners);
}

function buildRoundedCorners(
  vertices: readonly [Point, Point, Point],
  inset: number
): [RoundedTriangleCorner, RoundedTriangleCorner, RoundedTriangleCorner] {
  const result: RoundedTriangleCorner[] = [];
  for (let i = 0; i < 3; i += 1) {
    const prev = vertices[(i + 2) % 3];
    const vertex = vertices[i];
    const next = vertices[(i + 1) % 3];
    const lenPrev = distanceBetween(vertex, prev);
    const lenNext = distanceBetween(vertex, next);
    const pIn: Point =
      lenPrev > 0
        ? {
            x: vertex.x + ((prev.x - vertex.x) / lenPrev) * inset,
            y: vertex.y + ((prev.y - vertex.y) / lenPrev) * inset
          }
        : { ...vertex };
    const pOut: Point =
      lenNext > 0
        ? {
            x: vertex.x + ((next.x - vertex.x) / lenNext) * inset,
            y: vertex.y + ((next.y - vertex.y) / lenNext) * inset
          }
        : { ...vertex };
    result.push({ pIn, vertex, pOut });
  }
  return result as [RoundedTriangleCorner, RoundedTriangleCorner, RoundedTriangleCorner];
}

function buildTriangleCommands(width: number, height: number, inset: number): PathCommand[] {
  const vertices = getTriangleVertices(width, height);
  if (inset <= 0 || width <= 0 || height <= 0) {
    return [
      { cmd: 'M', x: vertices[0].x, y: vertices[0].y },
      { cmd: 'L', x: vertices[1].x, y: vertices[1].y },
      { cmd: 'L', x: vertices[2].x, y: vertices[2].y },
      { cmd: 'Z' }
    ];
  }

  const corners = buildRoundedCorners(vertices, inset);
  return [
    { cmd: 'M', x: corners[0].pOut.x, y: corners[0].pOut.y },
    { cmd: 'L', x: corners[1].pIn.x, y: corners[1].pIn.y },
    {
      cmd: 'Q',
      cx: corners[1].vertex.x,
      cy: corners[1].vertex.y,
      x: corners[1].pOut.x,
      y: corners[1].pOut.y
    },
    { cmd: 'L', x: corners[2].pIn.x, y: corners[2].pIn.y },
    {
      cmd: 'Q',
      cx: corners[2].vertex.x,
      cy: corners[2].vertex.y,
      x: corners[2].pOut.x,
      y: corners[2].pOut.y
    },
    { cmd: 'L', x: corners[0].pIn.x, y: corners[0].pIn.y },
    {
      cmd: 'Q',
      cx: corners[0].vertex.x,
      cy: corners[0].vertex.y,
      x: corners[0].pOut.x,
      y: corners[0].pOut.y
    },
    { cmd: 'Z' }
  ];
}

function isPointInPolygon(p: Point, points: readonly Point[]): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;
    const intersects = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function sampleRoundedTrianglePolygon(
  corners: readonly [RoundedTriangleCorner, RoundedTriangleCorner, RoundedTriangleCorner]
): Point[] {
  const polygon: Point[] = [];
  for (let i = 0; i < 3; i += 1) {
    const { pIn, vertex, pOut } = corners[i];
    for (let s = 0; s <= ROUNDED_CORNER_SAMPLES; s += 1) {
      const t = s / ROUNDED_CORNER_SAMPLES;
      const mt = 1 - t;
      polygon.push({
        x: mt * mt * pIn.x + 2 * mt * t * vertex.x + t * t * pOut.x,
        y: mt * mt * pIn.y + 2 * mt * t * vertex.y + t * t * pOut.y
      });
    }
  }
  return polygon;
}

function distanceToTriangleStroke(
  local: Point,
  width: number,
  height: number,
  inset: number
): number {
  const vertices = getTriangleVertices(width, height);
  if (inset <= 0 || width <= 0 || height <= 0) {
    return Math.min(
      distanceToSegment(local, vertices[0], vertices[1]),
      distanceToSegment(local, vertices[1], vertices[2]),
      distanceToSegment(local, vertices[2], vertices[0])
    );
  }

  const corners = buildRoundedCorners(vertices, inset);
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i += 1) {
    const nextCorner = corners[(i + 1) % 3];
    const edgeDist = distanceToSegment(local, corners[i].pOut, nextCorner.pIn);
    if (edgeDist < minDist) minDist = edgeDist;

    const cornerDist = distanceToQuadraticBezier(
      local,
      corners[i].pIn,
      corners[i].vertex,
      corners[i].pOut
    );
    if (cornerDist < minDist) minDist = cornerDist;
  }
  return minDist;
}

export const triangleElement: ElementDefinition<TriangleElement> = {
  type: 'triangle',
  capabilities: {
    styles: ['stroke', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'corners'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    ...createBaseFields('triangle', input, 100, 80),
    type: 'triangle'
  }),
  parse: raw => parseTriangleElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const inset = getTriangleCornerInset(el.width, el.height, el.style.corners);
    const hitTolerance = tolerance + el.style.strokeWidth / 2;
    const strokeDist = distanceToTriangleStroke(local, el.width, el.height, inset);

    if (el.style.fill !== 'transparent') {
      const vertices = getTriangleVertices(el.width, el.height);
      const inside =
        el.width > 0 && el.height > 0
          ? inset > 0
            ? isPointInPolygon(
                local,
                sampleRoundedTrianglePolygon(buildRoundedCorners(vertices, inset))
              )
            : isPointInPolygon(local, vertices)
          : false;
      return inside || strokeDist <= hitTolerance;
    }

    return strokeDist <= hitTolerance;
  },
  outline: el => ({
    kind: 'polygon',
    points: getTriangleVertices(el.width, el.height)
  }),
  textBox: el => {
    // At y = 0.5 * height the triangle spans 0.5 * width; placing the padded text box in the lower half keeps it inside the slanted sides.
    const width = Math.max(0, el.width * 0.5 - BOUND_TEXT_PADDING * 2);
    const height = Math.max(0, el.height * 0.5 - BOUND_TEXT_PADDING * 2);
    return {
      x: cleanZero((el.width - width) / 2),
      y: cleanZero(el.height * 0.75 - height / 2),
      width: cleanZero(width),
      height: cleanZero(height)
    };
  },
  resize: (el, change) => resizeSimpleBoxShape(el, change),
  draw: el => {
    const inset = getTriangleCornerInset(el.width, el.height, el.style.corners);
    const commands = buildTriangleCommands(el.width, el.height, inset);
    const useRoundedPath = inset > 0 && el.width > 0 && el.height > 0;
    const svgPath = useRoundedPath ? pathCommandsToSvgPath(commands) : '';
    const vertices = getTriangleVertices(el.width, el.height);

    return drawClosedShape({
      el,
      cleanCommands: commands,
      continuousRough: useRoundedPath,
      generateRough: (generator, options) =>
        useRoundedPath
          ? generator.path(svgPath, options)
          : generator.polygon(
              vertices.map(v => [v.x, v.y]),
              options
            )
    });
  }
};
