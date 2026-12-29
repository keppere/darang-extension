import type { EllipseElement } from '@ext/whiteboard/shared/format';
import { parseEllipseElement } from '@ext/whiteboard/shared/parse';
import type { PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import { distanceToSegment, type Point } from '@ext/whiteboard/renderer/core/geometry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { drawClosedShape } from '../shared/roughDraw';
import {
  createBaseFields,
  getElementBoxBounds,
  insetCenteredTextBox,
  pathCommandsToSvgPath,
  resizeSimpleBoxShape,
  worldToElementLocal
} from '../shared/shapeHelpers';

// Bezier circle approximation constant: 4 * (sqrt(2) - 1) / 3.
const ELLIPSE_KAPPA = 0.5522847498307936;

function buildEllipseCommands(width: number, height: number): PathCommand[] {
  const cx = width / 2;
  const cy = height / 2;
  const rx = width / 2;
  const ry = height / 2;
  const kx = rx * ELLIPSE_KAPPA;
  const ky = ry * ELLIPSE_KAPPA;

  return [
    { cmd: 'M', x: cx, y: cy - ry },
    { cmd: 'C', c1x: cx + kx, c1y: cy - ry, c2x: cx + rx, c2y: cy - ky, x: cx + rx, y: cy },
    { cmd: 'C', c1x: cx + rx, c1y: cy + ky, c2x: cx + kx, c2y: cy + ry, x: cx, y: cy + ry },
    { cmd: 'C', c1x: cx - kx, c1y: cy + ry, c2x: cx - rx, c2y: cy + ky, x: cx - rx, y: cy },
    { cmd: 'C', c1x: cx - rx, c1y: cy - ky, c2x: cx - kx, c2y: cy - ry, x: cx, y: cy - ry },
    { cmd: 'Z' }
  ];
}

function distanceToEllipsePerimeter(local: Point, width: number, height: number): number {
  const rx = width / 2;
  const ry = height / 2;
  const dx = local.x - rx;
  const dy = local.y - ry;

  if (rx <= 0 && ry <= 0) return Math.hypot(dx, dy);
  if (rx <= 0) return distanceToSegment(local, { x: 0, y: 0 }, { x: 0, y: height });
  if (ry <= 0) return distanceToSegment(local, { x: 0, y: 0 }, { x: width, y: 0 });

  const px = Math.abs(dx);
  const py = Math.abs(dy);
  let t = px === 0 && py === 0 ? Math.PI / 4 : Math.atan2(py * rx, px * ry);

  for (let i = 0; i < 6; i += 1) {
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    const f = (rx * rx - ry * ry) * cosT * sinT - px * rx * sinT + py * ry * cosT;
    const df = (rx * rx - ry * ry) * (cosT * cosT - sinT * sinT) - px * rx * cosT - py * ry * sinT;
    if (Math.abs(df) < 1e-12) break;
    t = Math.max(0, Math.min(Math.PI / 2, t - f / df));
  }

  return Math.hypot(px - rx * Math.cos(t), py - ry * Math.sin(t));
}

export const ellipseElement: ElementDefinition<EllipseElement> = {
  type: 'ellipse',
  capabilities: {
    styles: ['stroke', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    ...createBaseFields('ellipse', input, 100, 80),
    type: 'ellipse'
  }),
  parse: raw => parseEllipseElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const hitTolerance = tolerance + el.style.strokeWidth / 2;
    const perimeterDist = distanceToEllipsePerimeter(local, el.width, el.height);

    if (el.style.fill !== 'transparent') {
      const rx = el.width / 2;
      const ry = el.height / 2;
      const inside =
        rx > 0 && ry > 0 ? ((local.x - rx) / rx) ** 2 + ((local.y - ry) / ry) ** 2 <= 1 : false;
      return inside || perimeterDist <= hitTolerance;
    }

    return perimeterDist <= hitTolerance;
  },
  outline: el => ({
    kind: 'ellipse',
    cx: el.width / 2,
    cy: el.height / 2,
    rx: el.width / 2,
    ry: el.height / 2
  }),
  textBox: el =>
    insetCenteredTextBox(el.width, el.height, el.width * Math.SQRT1_2, el.height * Math.SQRT1_2),
  resize: (el, change) => resizeSimpleBoxShape(el, change),
  draw: el => {
    const commands = buildEllipseCommands(el.width, el.height);
    return drawClosedShape({
      el,
      cleanCommands: commands,
      curveFitting: 1,
      // roughjs draws its ellipse on past the start. Two solid passes hide that; one dashed or dotted line shows it as a tail.
      generateRough: (generator, options) =>
        options.disableMultiStroke
          ? generator.path(pathCommandsToSvgPath(commands), { ...options, preserveVertices: true })
          : generator.ellipse(el.width / 2, el.height / 2, el.width, el.height, options)
    });
  }
};
