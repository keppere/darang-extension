import type { ArrowElement } from '@ext/whiteboard/shared/format';
import { parseArrowElement } from '@ext/whiteboard/shared/parse';
import type { DrawOp } from '@ext/whiteboard/renderer/core/drawOps';
import { distanceToSegment } from '@ext/whiteboard/renderer/core/geometry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  applyEndpointResize,
  createPointsElementFields,
  drawLinearShaft,
  hitTestPolyline,
  pointAlongPolyline,
  resizePointsBox
} from '../shared/linear';
import {
  getLinearLocalBounds,
  getLinearPathBounds,
  getRenderedLinearPoints
} from '../shared/linearPath';
import { cleanZero, worldToElementLocal, wrapWithLabelClip } from '../shared/shapeHelpers';
import { drawArrowhead, getArrowheadHitSegments } from './arrowheads';

const MIN_ARROW_LABEL_WIDTH = 120;
const MIN_ARROW_LABEL_HEIGHT = 40;
const ARROW_LABEL_WIDTH_FRACTION = 0.7;

export const arrowElement: ElementDefinition<ArrowElement> = {
  type: 'arrow',
  capabilities: {
    styles: [
      'stroke',
      'strokeWidth',
      'strokeStyle',
      'roughness',
      'pathType',
      'startHead',
      'endHead'
    ],
    bindable: false,
    labelable: true,
    handles: 'endpoints'
  },
  createDefault: input => ({
    ...createPointsElementFields('arrow', input, [
      [0, 0],
      [input.width ?? 100, input.height ?? 0]
    ]),
    pathType: input.pathType ?? 'curved',
    startHead: input.startHead ?? 'none',
    endHead: input.endHead ?? 'arrow',
    ...(input.startBinding !== undefined ? { startBinding: input.startBinding } : {}),
    ...(input.endBinding !== undefined ? { endBinding: input.endBinding } : {})
  }),
  parse: raw => parseArrowElement(raw),
  bounds: el => getLinearPathBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    const hitTolerance = tolerance + el.style.strokeWidth / 2;
    if (hitTestPolyline(getRenderedLinearPoints(el), local, hitTolerance)) return true;

    for (const [a, b] of getArrowheadHitSegments(el)) {
      if (distanceToSegment(local, a, b) <= hitTolerance) return true;
    }
    return false;
  },
  textBox: el => {
    const rendered = getRenderedLinearPoints(el);
    const mid = pointAlongPolyline(rendered, 0.5);
    const localBounds = getLinearLocalBounds(el);
    const width = cleanZero(
      Math.max(localBounds.width * ARROW_LABEL_WIDTH_FRACTION, MIN_ARROW_LABEL_WIDTH)
    );
    const height = cleanZero(Math.max(localBounds.height * 0.5, MIN_ARROW_LABEL_HEIGHT));
    return {
      x: cleanZero(mid.x - width / 2),
      y: cleanZero(mid.y - height / 2),
      width,
      height
    };
  },
  resize: (el, change) => {
    if (change.kind === 'box') {
      return resizePointsBox(el, change);
    }

    const resized = applyEndpointResize(el, change);
    const next: ArrowElement = { ...resized };
    if (change.handle === 'start') {
      if (change.binding !== undefined) {
        next.startBinding = change.binding;
      } else {
        delete next.startBinding;
      }
    } else {
      if (change.binding !== undefined) {
        next.endBinding = change.binding;
      } else {
        delete next.endBinding;
      }
    }
    return next;
  },
  draw: (el, ctx) => {
    const shaft = drawLinearShaft(el);
    const ops: DrawOp[] = [...shaft.ops];
    const isClean = el.style.roughness === 0;

    ops.push(
      ...drawArrowhead(el.startHead, {
        el,
        position: 'start',
        ...(isClean ? {} : { tipOverride: shaft.startTip })
      })
    );
    ops.push(
      ...drawArrowhead(el.endHead, {
        el,
        position: 'end',
        ...(isClean ? {} : { tipOverride: shaft.endTip })
      })
    );

    return wrapWithLabelClip(ops, ctx.labelBox);
  }
};
