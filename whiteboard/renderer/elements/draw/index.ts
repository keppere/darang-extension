import { getStroke } from 'perfect-freehand';
import type { DrawElement, PointTuple } from '@ext/whiteboard/shared/format';
import { parseDrawElement } from '@ext/whiteboard/shared/parse';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { createPointsElementFields, hitTestPolyline, resizePointsBox } from '../shared/linear';
import { cleanZero, getElementBoxBounds, worldToElementLocal } from '../shared/shapeHelpers';

const FREEDRAW_SIZE_FACTOR = 4.25;
const FREEDRAW_THINNING = 0.6;
const FREEDRAW_SMOOTHING = 0.5;
const FREEDRAW_STREAMLINE = 0.5;

export const drawElement: ElementDefinition<DrawElement> = {
  type: 'draw',
  capabilities: {
    styles: ['stroke', 'strokeWidth'],
    bindable: false,
    labelable: false,
    handles: 'box'
  },
  createDefault: input => createPointsElementFields('draw', input, [[0, 0]]),
  parse: raw => parseDrawElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const inkRadius = (el.style.strokeWidth * FREEDRAW_SIZE_FACTOR) / 2;
    return hitTestPolyline(el.points, local, tolerance + inkRadius);
  },
  resize: (el, change) => (change.kind === 'box' ? resizePointsBox(el, change) : el),
  draw: el => {
    const pressures = el.pressures;
    const hasExplicitPressures = pressures !== undefined && pressures.length === el.points.length;

    const inputPoints = hasExplicitPressures
      ? el.points.map(([x, y], index) => [x, y, pressures[index]])
      : el.points.map(([x, y]) => [x, y]);

    const contour = getStroke(inputPoints, {
      simulatePressure: !hasExplicitPressures,
      size: el.style.strokeWidth * FREEDRAW_SIZE_FACTOR,
      thinning: FREEDRAW_THINNING,
      smoothing: FREEDRAW_SMOOTHING,
      streamline: FREEDRAW_STREAMLINE,
      easing: t => Math.sin((t * Math.PI) / 2),
      last: true
    });

    if (contour.length === 0) return [];
    const points: PointTuple[] = contour.map(([x, y]) => [cleanZero(x), cleanZero(y)]);

    return [
      {
        kind: 'contour',
        points,
        color: el.style.stroke
      }
    ];
  }
};
