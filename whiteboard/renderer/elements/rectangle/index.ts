import type { RectangleElement } from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import type { PathCommand } from '@ext/whiteboard/renderer/core/drawOps';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { drawClosedShape } from '../shared/roughDraw';
import {
  createBaseFields,
  getCornerRadius,
  getElementBoxBounds,
  insetCenteredTextBox,
  pathCommandsToSvgPath,
  resizeSimpleBoxShape,
  worldToElementLocal
} from '../shared/shapeHelpers';

function buildRectangleCommands(width: number, height: number, radius: number): PathCommand[] {
  if (radius <= 0 || width <= 0 || height <= 0) {
    return [
      { cmd: 'M', x: 0, y: 0 },
      { cmd: 'L', x: width, y: 0 },
      { cmd: 'L', x: width, y: height },
      { cmd: 'L', x: 0, y: height },
      { cmd: 'Z' }
    ];
  }
  const r = Math.min(radius, width / 2, height / 2);
  return [
    { cmd: 'M', x: r, y: 0 },
    { cmd: 'L', x: width - r, y: 0 },
    { cmd: 'Q', cx: width, cy: 0, x: width, y: r },
    { cmd: 'L', x: width, y: height - r },
    { cmd: 'Q', cx: width, cy: height, x: width - r, y: height },
    { cmd: 'L', x: r, y: height },
    { cmd: 'Q', cx: 0, cy: height, x: 0, y: height - r },
    { cmd: 'L', x: 0, y: r },
    { cmd: 'Q', cx: 0, cy: 0, x: r, y: 0 },
    { cmd: 'Z' }
  ];
}

function signedDistanceToRoundedRect(
  px: number,
  py: number,
  width: number,
  height: number,
  radius: number
): number {
  const r = Math.min(radius, width / 2, height / 2);
  const hx = width / 2 - r;
  const hy = height / 2 - r;
  const qx = Math.abs(px - width / 2) - hx;
  const qy = Math.abs(py - height / 2) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

export const rectangleElement: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: {
    styles: ['stroke', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'corners'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    ...createBaseFields('rectangle', input, 100, 60),
    type: 'rectangle'
  }),
  parse: raw => parseRectangleElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const radius = getCornerRadius(Math.min(el.width, el.height), el.style.corners);
    const signedDist = signedDistanceToRoundedRect(local.x, local.y, el.width, el.height, radius);
    const hitTolerance = tolerance + el.style.strokeWidth / 2;
    return el.style.fill !== 'transparent'
      ? signedDist <= hitTolerance
      : Math.abs(signedDist) <= hitTolerance;
  },
  outline: el => ({
    kind: 'roundedRect',
    x: 0,
    y: 0,
    width: el.width,
    height: el.height,
    radius: getCornerRadius(Math.min(el.width, el.height), el.style.corners)
  }),
  textBox: el => insetCenteredTextBox(el.width, el.height, el.width, el.height),
  resize: (el, change) => resizeSimpleBoxShape(el, change),
  draw: el => {
    const radius = getCornerRadius(Math.min(el.width, el.height), el.style.corners);
    const commands = buildRectangleCommands(el.width, el.height, radius);
    const useRoundedPath = radius > 0 && el.width > 0 && el.height > 0;
    const svgPath = useRoundedPath ? pathCommandsToSvgPath(commands) : '';

    return drawClosedShape({
      el,
      cleanCommands: commands,
      continuousRough: useRoundedPath,
      generateRough: (generator, options) =>
        useRoundedPath
          ? generator.path(svgPath, options)
          : generator.rectangle(0, 0, el.width, el.height, options)
    });
  }
};
