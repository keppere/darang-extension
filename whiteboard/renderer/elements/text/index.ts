import type { TextElement } from '@ext/whiteboard/shared/format';
import { parseTextElement } from '@ext/whiteboard/shared/parse';
import { boundsCenter, boundsContainsPoint } from '@ext/whiteboard/renderer/core/geometry';
import type { BoxHandle, ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  cleanZero,
  computeBoxResize,
  createBaseFields,
  getElementBoxBounds,
  worldToElementLocal
} from '../shared/shapeHelpers';

const DEFAULT_FONT_SIZE = 20;
const DEFAULT_LINE_HEIGHT = 1.25;
const MIN_FONT_SIZE = 8;

function isCorner(handle: BoxHandle): boolean {
  return handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
}

function isHorizontalSide(handle: BoxHandle): boolean {
  return handle === 'e' || handle === 'w';
}

function anchorResizedTextBox(
  originX: number,
  originY: number,
  boxWidth: number,
  boxHeight: number,
  finalWidth: number,
  finalHeight: number,
  handle: BoxHandle,
  fromCenter: boolean,
  originalCenter: { x: number; y: number },
  flippedX: boolean,
  flippedY: boolean
): { x: number; y: number } {
  if (fromCenter) {
    return {
      x: cleanZero(originalCenter.x - finalWidth / 2),
      y: cleanZero(originalCenter.y - finalHeight / 2)
    };
  }
  const isLeft = handle === 'nw' || handle === 'w' || handle === 'sw';
  const isRight = handle === 'ne' || handle === 'e' || handle === 'se';
  const isTop = handle === 'nw' || handle === 'n' || handle === 'ne';
  const isBottom = handle === 'sw' || handle === 's' || handle === 'se';

  const anchorRight = isLeft ? !flippedX : isRight ? flippedX : false;
  const anchorBottom = isTop ? !flippedY : isBottom ? flippedY : false;

  const x = anchorRight ? originX + boxWidth - finalWidth : originX;
  const y = anchorBottom ? originY + boxHeight - finalHeight : originY;
  return { x: cleanZero(x), y: cleanZero(y) };
}

export const textElement: ElementDefinition<TextElement> = {
  type: 'text',
  capabilities: {
    styles: ['stroke', 'font', 'fontSize', 'align', 'verticalAlign'],
    bindable: false,
    labelable: false,
    handles: 'box'
  },
  createDefault: input => ({
    ...createBaseFields('text', input, 0, 0),
    type: 'text',
    text: input.text ?? '',
    font: input.font ?? 'hand',
    fontSize: input.fontSize ?? DEFAULT_FONT_SIZE,
    lineHeight: input.lineHeight ?? DEFAULT_LINE_HEIGHT,
    align: input.align ?? (input.containerId ? 'center' : 'left'),
    verticalAlign: input.verticalAlign ?? (input.containerId ? 'middle' : 'top'),
    autoResize:
      input.autoResize ?? (input.containerId === undefined || input.labelPosition !== undefined),
    ...(input.containerId !== undefined ? { containerId: input.containerId } : {}),
    ...(input.labelPosition !== undefined ? { labelPosition: input.labelPosition } : {})
  }),
  parse: raw => parseTextElement(raw),
  bounds: el => getElementBoxBounds(el),
  hitTest: (el, point, tolerance) => {
    const local = worldToElementLocal(el, point);
    return boundsContainsPoint(
      { x: 0, y: 0, width: el.width, height: el.height },
      local,
      tolerance
    );
  },
  resize: (el, change, env) => {
    if (change.kind !== 'box') return el;

    const elBounds = { x: el.x, y: el.y, width: el.width, height: el.height };
    const originalCenter = boundsCenter(elBounds);
    const { bounds: nextBox, flippedX, flippedY } = computeBoxResize(elBounds, change);
    const { handle, fromCenter = false } = change;

    if (isCorner(handle)) {
      const scale =
        el.height > 0 ? nextBox.height / el.height : el.width > 0 ? nextBox.width / el.width : 1;
      const nextFontSize = Math.max(
        MIN_FONT_SIZE,
        cleanZero(el.fontSize * (scale > 0 ? scale : 1))
      );

      if (el.text.length === 0) {
        return {
          ...el,
          x: nextBox.x,
          y: nextBox.y,
          width: nextBox.width,
          height: nextBox.height,
          fontSize: nextFontSize
        };
      }

      const measured = env.measureText({
        text: el.text,
        font: el.font,
        fontSize: nextFontSize,
        lineHeight: el.lineHeight,
        maxWidth: el.autoResize ? undefined : Math.max(1, nextBox.width)
      });
      const finalWidth = el.autoResize ? cleanZero(measured.width) : nextBox.width;
      const finalHeight = el.autoResize
        ? cleanZero(measured.height)
        : cleanZero(Math.max(nextBox.height, measured.height));
      const pos = anchorResizedTextBox(
        nextBox.x,
        nextBox.y,
        nextBox.width,
        nextBox.height,
        finalWidth,
        finalHeight,
        handle,
        fromCenter,
        originalCenter,
        flippedX,
        flippedY
      );
      return {
        ...el,
        x: pos.x,
        y: pos.y,
        width: finalWidth,
        height: finalHeight,
        fontSize: nextFontSize
      };
    }

    if (isHorizontalSide(handle)) {
      const wrapWidth = Math.max(1, nextBox.width);
      const measured = env.measureText({
        text: el.text,
        font: el.font,
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        maxWidth: wrapWidth
      });
      const finalHeight =
        el.text.length > 0
          ? cleanZero(measured.height)
          : cleanZero(Math.max(nextBox.height, measured.height));
      const pos = anchorResizedTextBox(
        nextBox.x,
        nextBox.y,
        nextBox.width,
        nextBox.height,
        nextBox.width,
        finalHeight,
        handle,
        fromCenter,
        originalCenter,
        flippedX,
        flippedY
      );
      return {
        ...el,
        x: pos.x,
        y: pos.y,
        width: nextBox.width,
        height: finalHeight,
        autoResize: false
      };
    }

    const measured = env.measureText({
      text: el.text,
      font: el.font,
      fontSize: el.fontSize,
      lineHeight: el.lineHeight,
      maxWidth: el.autoResize ? undefined : Math.max(1, nextBox.width)
    });
    const finalHeight =
      el.text.length > 0 ? cleanZero(Math.max(nextBox.height, measured.height)) : nextBox.height;
    const pos = anchorResizedTextBox(
      nextBox.x,
      nextBox.y,
      nextBox.width,
      nextBox.height,
      nextBox.width,
      finalHeight,
      handle,
      fromCenter,
      originalCenter,
      flippedX,
      flippedY
    );
    return {
      ...el,
      x: pos.x,
      y: pos.y,
      width: nextBox.width,
      height: finalHeight
    };
  },
  draw: (el, ctx) => {
    const shouldWrap =
      !el.autoResize ||
      (el.containerId !== undefined && el.labelPosition === undefined && el.width > 0);
    const measured = ctx.measureText({
      text: el.text,
      font: el.font,
      fontSize: el.fontSize,
      lineHeight: el.lineHeight,
      maxWidth: shouldWrap ? Math.max(0, el.width) : undefined
    });

    return [
      {
        kind: 'text',
        text: el.text,
        lines: measured.lines.map(line => line.text),
        bounds: { x: 0, y: 0, width: el.width, height: el.height },
        color: el.style.stroke,
        font: el.font,
        fontSize: el.fontSize,
        lineHeight: el.lineHeight,
        align: el.align,
        verticalAlign: el.verticalAlign
      }
    ];
  }
};
