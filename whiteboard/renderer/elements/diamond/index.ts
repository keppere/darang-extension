import type { CornerStyle, DiamondElement } from '@ext/whiteboard/shared/format';
import { parseDiamondElement } from '@ext/whiteboard/shared/parse';
import type { PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import { distanceToSegment, type Point } from '@ext/whiteboard/renderer/core/geometry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { drawClosedShape } from '../shared/roughDraw';
import {
  DEFAULT_ADAPTIVE_RADIUS,
  DEFAULT_PROPORTIONAL_RADIUS,
  createBaseFields,
  distanceToQuadraticBezier,
  getElementBoxBounds,
  insetCenteredTextBox,
  pathCommandsToSvgPath,
  resizeSimpleBoxShape,
  worldToElementLocal
} from '../shared/shapeHelpers';

function getDiamondCornerOffsets(
  width: number,
  height: number,
  corners: CornerStyle
): { rx: number; ry: number } {
  if (corners === 'sharp' || width <= 0 || height <= 0) {
    return { rx: 0, ry: 0 };
  }
  const halfW = width / 2;
  const halfH = height / 2;
  const t = Math.min(DEFAULT_PROPORTIONAL_RADIUS, DEFAULT_ADAPTIVE_RADIUS / Math.max(halfW, halfH));
  return {
    rx: halfW * t,
    ry: halfH * t
  };
}

function getDiamondVertices(width: number, height: number): [Point, Point, Point, Point] {
  return [
    { x: width / 2, y: 0 },
    { x: width, y: height / 2 },
    { x: width / 2, y: height },
    { x: 0, y: height / 2 }
  ];
}

function buildDiamondCommands(
  width: number,
  height: number,
  rx: number,
  ry: number
): PathCommand[] {
  const [top, right, bottom, left] = getDiamondVertices(width, height);
  if (rx <= 0 || ry <= 0 || width <= 0 || height <= 0) {
    return [
      { cmd: 'M', x: top.x, y: top.y },
      { cmd: 'L', x: right.x, y: right.y },
      { cmd: 'L', x: bottom.x, y: bottom.y },
      { cmd: 'L', x: left.x, y: left.y },
      { cmd: 'Z' }
    ];
  }

  return [
    { cmd: 'M', x: top.x + rx, y: top.y + ry },
    { cmd: 'L', x: right.x - rx, y: right.y - ry },
    { cmd: 'Q', cx: right.x, cy: right.y, x: right.x - rx, y: right.y + ry },
    { cmd: 'L', x: bottom.x + rx, y: bottom.y - ry },
    { cmd: 'Q', cx: bottom.x, cy: bottom.y, x: bottom.x - rx, y: bottom.y - ry },
    { cmd: 'L', x: left.x + rx, y: left.y + ry },
    { cmd: 'Q', cx: left.x, cy: left.y, x: left.x + rx, y: left.y - ry },
    { cmd: 'L', x: top.x - rx, y: top.y + ry },
    { cmd: 'Q', cx: top.x, cy: top.y, x: top.x + rx, y: top.y + ry },
    { cmd: 'Z' }
  ];
}

function isPointInsideSharpDiamond(local: Point, width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const nx = Math.abs(local.x - width / 2) / (width / 2);
  const ny = Math.abs(local.y - height / 2) / (height / 2);
  return nx + ny <= 1;
}

function distanceToDiamondStroke(
  local: Point,
  width: number,
  height: number,
  rx: number,
  ry: number
): number {
  const [top, right, bottom, left] = getDiamondVertices(width, height);
  if (rx <= 0 || ry <= 0 || width <= 0 || height <= 0) {
    return Math.min(
      distanceToSegment(local, top, right),
      distanceToSegment(local, right, bottom),
      distanceToSegment(local, bottom, left),
      distanceToSegment(local, left, top)
    );
  }

  const edges: Array<[Point, Point]> = [
    [
      { x: top.x + rx, y: top.y + ry },
      { x: right.x - rx, y: right.y - ry }
    ],
    [
      { x: right.x - rx, y: right.y + ry },
      { x: bottom.x + rx, y: bottom.y - ry }
    ],
    [
      { x: bottom.x - rx, y: bottom.y - ry },
      { x: left.x + rx, y: left.y + ry }
    ],
    [
      { x: left.x + rx, y: left.y - ry },
      { x: top.x - rx, y: top.y + ry }
    ]
  ];

  const corners: Array<[Point, Point, Point]> = [
    [{ x: top.x - rx, y: top.y + ry }, top, { x: top.x + rx, y: top.y + ry }],
    [{ x: right.x - rx, y: right.y - ry }, right, { x: right.x - rx, y: right.y + ry }],
    [{ x: bottom.x + rx, y: bottom.y - ry }, bottom, { x: bottom.x - rx, y: bottom.y - ry }],
    [{ x: left.x + rx, y: left.y + ry }, left, { x: left.x + rx, y: left.y - ry }]
  ];

  let minDist = Number.POSITIVE_INFINITY;
  for (const [a, b] of edges) {
    const d = distanceToSegment(local, a, b);
    if (d < minDist) minDist = d;
  }
  for (const [p0, cp, p2] of corners) {
    const d = distanceToQuadraticBezier(local, p0, cp, p2);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

export const diamondElement: ElementDefinition<DiamondElement> = {
  type: 'diamond',
  capabilities: {
    styles: ['stroke', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'corners'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    ...createBaseFields('diamond', input, 100, 80),
    type: 'diamond'
  }),
  parse: raw => parseDiamondElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const { rx, ry } = getDiamondCornerOffsets(el.width, el.height, el.style.corners);
    const hitTolerance = tolerance + el.style.strokeWidth / 2;
    const strokeDist = distanceToDiamondStroke(local, el.width, el.height, rx, ry);

    if (el.style.fill !== 'transparent') {
      // For rounded diamonds, ensure the clipped corner tips outside the quadratic cap are not treated as inside.
      const insideSharp = isPointInsideSharpDiamond(local, el.width, el.height);
      const inside =
        rx > 0 && ry > 0
          ? insideSharp &&
            Math.abs(local.x - el.width / 2) <= el.width / 2 - rx / 2 &&
            Math.abs(local.y - el.height / 2) <= el.height / 2 - ry / 2
          : insideSharp;
      return inside || strokeDist <= hitTolerance;
    }

    return strokeDist <= hitTolerance;
  },
  outline: el => ({
    kind: 'polygon',
    points: getDiamondVertices(el.width, el.height)
  }),
  textBox: el => insetCenteredTextBox(el.width, el.height, el.width * 0.5, el.height * 0.5),
  resize: (el, change) => resizeSimpleBoxShape(el, change),
  draw: el => {
    const { rx, ry } = getDiamondCornerOffsets(el.width, el.height, el.style.corners);
    const commands = buildDiamondCommands(el.width, el.height, rx, ry);
    const useRoundedPath = rx > 0 && ry > 0 && el.width > 0 && el.height > 0;
    const svgPath = useRoundedPath ? pathCommandsToSvgPath(commands) : '';
    const vertices = getDiamondVertices(el.width, el.height);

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
