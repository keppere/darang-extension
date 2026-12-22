import type { LineElement } from '@ext/whiteboard/shared/format';
import { parseLineElement } from '@ext/whiteboard/shared/parse';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  applyEndpointResize,
  createPointsElementFields,
  drawLinearShaft,
  hitTestPolyline,
  resizePointsBox
} from '../shared/linear';
import { getLinearPathBounds, getRenderedLinearPoints } from '../shared/linearPath';
import { worldToElementLocal } from '../shared/shapeHelpers';

export const lineElement: ElementDefinition<LineElement> = {
  type: 'line',
  capabilities: {
    styles: ['stroke', 'strokeWidth', 'strokeStyle', 'roughness', 'pathType'],
    bindable: false,
    labelable: false,
    handles: 'endpoints'
  },
  createDefault: input => ({
    ...createPointsElementFields('line', input, [
      [0, 0],
      [input.width ?? 100, input.height ?? 0]
    ]),
    pathType: input.pathType ?? 'curved'
  }),
  parse: raw => parseLineElement(raw),
  bounds: el => getLinearPathBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    return hitTestPolyline(
      getRenderedLinearPoints(el),
      local,
      tolerance + el.style.strokeWidth / 2
    );
  },
  resize: (el, change) =>
    change.kind === 'box' ? resizePointsBox(el, change) : applyEndpointResize(el, change),
  draw: el => drawLinearShaft(el).ops
};
