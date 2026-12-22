import {
  DEFAULT_ELEMENT_STYLE,
  type ArrowElement,
  type RectangleElement
} from '@ext/whiteboard/shared/format';
import { parseArrowElement, parseRectangleElement } from '@ext/whiteboard/shared/parse';
import {
  boundsContainsPoint,
  boundsFromPoints,
  distanceToSegment,
  pointFromTuple
} from '@ext/whiteboard/renderer/core/geometry';
import { describeElementContract } from './contractTest';
import type { ElementDefinition } from './types';

const stubBoxDefinition: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: {
    styles: ['stroke', 'fill', 'fillStyle', 'strokeWidth', 'strokeStyle', 'roughness', 'corners'],
    bindable: true,
    labelable: true,
    handles: 'box'
  },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: input.seed ?? 1,
    groupIds: [],
    style: { ...DEFAULT_ELEMENT_STYLE, ...input.style }
  }),
  parse: raw => parseRectangleElement(raw),
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tolerance) =>
    boundsContainsPoint({ x: el.x, y: el.y, width: el.width, height: el.height }, pt, tolerance),
  outline: el => ({
    kind: 'roundedRect',
    x: 0,
    y: 0,
    width: el.width,
    height: el.height,
    radius: el.style.corners === 'round' ? 8 : 0
  }),
  textBox: el => ({
    x: 8,
    y: 8,
    width: Math.max(0, el.width - 16),
    height: Math.max(0, el.height - 16)
  }),
  resize: (el, change) =>
    change.kind === 'box'
      ? {
          ...el,
          x: change.bounds.x,
          y: change.bounds.y,
          width: change.bounds.width,
          height: change.bounds.height
        }
      : el,
  draw: el => [
    {
      kind: 'path',
      commands: [
        { cmd: 'M', x: 0, y: 0 },
        { cmd: 'L', x: el.width, y: 0 },
        { cmd: 'L', x: el.width, y: el.height },
        { cmd: 'L', x: 0, y: el.height },
        { cmd: 'Z' }
      ],
      stroke: el.style.stroke,
      fill: el.style.fill,
      strokeWidth: el.style.strokeWidth,
      strokeStyle: el.style.strokeStyle
    }
  ]
};

const stubEndpointDefinition: ElementDefinition<ArrowElement> = {
  type: 'arrow',
  capabilities: {
    styles: ['stroke', 'strokeWidth', 'strokeStyle', 'roughness', 'startHead', 'endHead'],
    bindable: false,
    labelable: true,
    handles: 'endpoints'
  },
  createDefault: input => {
    const points = input.points
      ? input.points.map(([px, py]): [number, number] => [px, py])
      : [[0, 0] as [number, number], [input.width ?? 100, input.height ?? 0] as [number, number]];
    const localBox = boundsFromPoints(points.map(pointFromTuple));
    return {
      id: input.id,
      type: 'arrow',
      x: input.x + localBox.x,
      y: input.y + localBox.y,
      width: localBox.width,
      height: localBox.height,
      angle: 0,
      seed: input.seed ?? 1,
      groupIds: [],
      style: { ...DEFAULT_ELEMENT_STYLE, ...input.style },
      points: points.map(([px, py]) => [px - localBox.x, py - localBox.y]),
      startHead: input.startHead ?? 'none',
      endHead: input.endHead ?? 'arrow'
    };
  },
  parse: raw => parseArrowElement(raw),
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: (el, pt, tolerance) => {
    const start = { x: el.x + el.points[0][0], y: el.y + el.points[0][1] };
    const end = {
      x: el.x + el.points[el.points.length - 1][0],
      y: el.y + el.points[el.points.length - 1][1]
    };
    return distanceToSegment(pt, start, end) <= tolerance;
  },
  resize: (el, change) => {
    if (change.kind === 'box') {
      return { ...el, ...change.bounds };
    }
    const worldStart = { x: el.x + el.points[0][0], y: el.y + el.points[0][1] };
    const worldEnd = {
      x: el.x + el.points[el.points.length - 1][0],
      y: el.y + el.points[el.points.length - 1][1]
    };
    const nextStart = change.handle === 'start' ? change.point : worldStart;
    const nextEnd = change.handle === 'end' ? change.point : worldEnd;
    const box = boundsFromPoints([nextStart, nextEnd]);
    return {
      ...el,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      points: [
        [nextStart.x - box.x, nextStart.y - box.y],
        [nextEnd.x - box.x, nextEnd.y - box.y]
      ]
    };
  },
  draw: (el, ctx) => {
    const strokeOp = {
      kind: 'path' as const,
      commands: [
        { cmd: 'M' as const, x: el.points[0][0], y: el.points[0][1] },
        { cmd: 'L' as const, x: el.points[1][0], y: el.points[1][1] }
      ],
      stroke: el.style.stroke,
      strokeWidth: el.style.strokeWidth,
      strokeStyle: el.style.strokeStyle
    };
    if (ctx.labelBox) {
      return [{ kind: 'clip', mode: 'exclude', rect: ctx.labelBox, ops: [strokeOp] }];
    }
    return [strokeOp];
  }
};

describeElementContract(stubBoxDefinition, {
  hitPoint: el => ({ x: el.x + el.width / 2, y: el.y + el.height / 2 })
});

describeElementContract(stubEndpointDefinition, {
  hitPoint: el => ({ x: el.x + el.points[0][0], y: el.y + el.points[0][1] })
});
