import type { ArrowElement, Arrowhead } from '@ext/whiteboard/shared/format';
import type { DrawOp } from '@ext/whiteboard/renderer/core/drawOps';
import { rotatePoint, type Point } from '@ext/whiteboard/renderer/core/geometry';
import { resolveRoughShaftTip } from '../shared/linear';
import { getLinearEndpointTangents } from '../shared/linearPath';
import { buildRoughOptions, getDashArray, getRoughGenerator } from '../shared/roughDraw';

export { resolveRoughShaftTip };

const DEFAULT_ARROWHEAD_SIZE = 25;
const ARROWHEAD_BASE_ANGLE_DEG = 20;
const ARROWHEAD_WIDEST_ANGLE_DEG = 30;
const ARROWHEAD_WIDEST_SIZE = 10;

export interface ArrowheadWings {
  tip: Point;
  leftWing: Point;
  rightWing: Point;
}

function getArrowheadAngleRad(size: number): number {
  const clamped = Math.max(0, Math.min(ARROWHEAD_WIDEST_SIZE, size));
  const t = ARROWHEAD_WIDEST_SIZE > 0 ? clamped / ARROWHEAD_WIDEST_SIZE : 1;
  const deg =
    ARROWHEAD_WIDEST_ANGLE_DEG + (ARROWHEAD_BASE_ANGLE_DEG - ARROWHEAD_WIDEST_ANGLE_DEG) * t;
  return (deg * Math.PI) / 180;
}

export function computeArrowheadWings(
  tip: Point,
  adjacent: Point,
  pathLength: number
): ArrowheadWings | null {
  const dx = tip.x - adjacent.x;
  const dy = tip.y - adjacent.y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0 || pathLength === 0) return null;

  const nx = dx / dist;
  const ny = dy / dist;
  const size = Math.min(DEFAULT_ARROWHEAD_SIZE, pathLength * 0.5);
  if (size <= 0) return null;

  const base: Point = { x: tip.x - nx * size, y: tip.y - ny * size };
  const angleRad = getArrowheadAngleRad(size);
  return {
    tip,
    leftWing: rotatePoint(base, tip, -angleRad),
    rightWing: rotatePoint(base, tip, angleRad)
  };
}

export interface ArrowheadDrawContext {
  el: ArrowElement;
  position: 'start' | 'end';
  tipOverride?: Point;
}

type ArrowheadDrawer = (ctx: ArrowheadDrawContext) => DrawOp[];

function drawOpenArrowhead({ el, position, tipOverride }: ArrowheadDrawContext): DrawOp[] {
  const tangents = getLinearEndpointTangents(el);
  const endpoint = position === 'start' ? tangents.start : tangents.end;
  if (!endpoint) return [];

  const tip = tipOverride ?? endpoint.tip;
  const adjacent = tipOverride
    ? {
        x: endpoint.adjacent.x + (tipOverride.x - endpoint.tip.x),
        y: endpoint.adjacent.y + (tipOverride.y - endpoint.tip.y)
      }
    : endpoint.adjacent;
  const wings = computeArrowheadWings(tip, adjacent, tangents.totalLength);
  if (!wings) return [];

  const { style } = el;
  const headStrokeStyle = style.strokeStyle === 'dotted' ? 'dotted' : 'solid';

  if (style.roughness === 0) {
    return [
      {
        kind: 'path',
        commands: [
          { cmd: 'M', x: wings.leftWing.x, y: wings.leftWing.y },
          { cmd: 'L', x: wings.tip.x, y: wings.tip.y },
          { cmd: 'L', x: wings.rightWing.x, y: wings.rightWing.y }
        ],
        stroke: style.stroke,
        strokeWidth: style.strokeWidth,
        strokeStyle: headStrokeStyle,
        lineCap: 'round',
        lineJoin: 'round'
      }
    ];
  }

  const baseOptions = buildRoughOptions(el, { isLinear: true, fillAllowed: false });
  const headRoughness = Math.min(1, baseOptions.roughness ?? 0);
  const headDash =
    headStrokeStyle === 'dotted'
      ? getDashArray('dotted', Math.max(1, style.strokeWidth - 1))
      : undefined;
  const lineOptions = {
    ...baseOptions,
    roughness: headRoughness,
    strokeLineDash: headDash ? [headDash[0], Math.max(2, headDash[1] - 1)] : undefined,
    disableMultiStroke: headStrokeStyle !== 'solid'
  };

  const generator = getRoughGenerator();
  const leftDrawable = generator.line(
    wings.leftWing.x,
    wings.leftWing.y,
    wings.tip.x,
    wings.tip.y,
    lineOptions
  );
  const rightDrawable = generator.line(
    wings.rightWing.x,
    wings.rightWing.y,
    wings.tip.x,
    wings.tip.y,
    lineOptions
  );

  return [
    {
      kind: 'rough',
      drawable: leftDrawable,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
      strokeStyle: headStrokeStyle
    },
    {
      kind: 'rough',
      drawable: rightDrawable,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
      strokeStyle: headStrokeStyle
    }
  ];
}

/**
 * Exhaustive per-arrowhead renderer table. Extending `ARROWHEADS` (e.g. crow's foot in v1.1)
 * requires adding an entry here so no head type is silently dropped.
 */
const ARROWHEAD_DRAWERS: Record<Arrowhead, ArrowheadDrawer | null> = {
  none: null,
  arrow: drawOpenArrowhead
};

export function drawArrowhead(head: Arrowhead, ctx: ArrowheadDrawContext): DrawOp[] {
  const drawer = ARROWHEAD_DRAWERS[head];
  return drawer ? drawer(ctx) : [];
}

/** Return line segments representing visible arrowheads for hit testing. */
export function getArrowheadHitSegments(el: ArrowElement): Array<[Point, Point]> {
  const segments: Array<[Point, Point]> = [];
  const tangents = getLinearEndpointTangents(el);
  const entries: Array<[Arrowhead, 'start' | 'end']> = [
    [el.startHead, 'start'],
    [el.endHead, 'end']
  ];
  for (const [head, position] of entries) {
    if (head === 'none') continue;
    const endpoint = position === 'start' ? tangents.start : tangents.end;
    if (!endpoint) continue;
    const wings = computeArrowheadWings(endpoint.tip, endpoint.adjacent, tangents.totalLength);
    if (!wings) continue;
    segments.push([wings.leftWing, wings.tip], [wings.rightWing, wings.tip]);
  }
  return segments;
}
