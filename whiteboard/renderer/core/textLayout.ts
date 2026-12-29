import { isRecord } from '@shared/utils/guards';
import { clamp } from '@shared/utils/math';
import {
  CORNER_STYLES,
  FILL_STYLES,
  ROUGHNESS_LEVELS,
  STROKE_STYLES,
  isFillColorId,
  isStrokeColorId,
  type BaseElement,
  type ElementStyle,
  type PointTuple,
  type TextAlign,
  type TextFont,
  type TextVerticalAlign,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import type { MeasureEnv, MeasuredText, TextLineMetrics, TextMeasureInput } from './drawOps';
import { distanceBetween, type Bounds, type Point } from './geometry';

export const DEFAULT_CONTAINER_LABEL_PADDING = 8;

export type LineWidthMeasurer = (text: string) => number;
export type FontLineWidthMeasurer = (text: string, font: TextFont, fontSize: number) => number;

export interface TextLayoutInput {
  text: string;
  font: TextFont;
  fontSize: number;
  lineHeight: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  box: Bounds;
  autoResize: boolean;
}

export interface PositionedTextLine {
  text: string;
  width: number;
  x: number;
  y: number;
  height: number;
}

export interface TextLayoutResult {
  width: number;
  height: number;
  lineHeightPx: number;
  contentBounds: Bounds;
  lines: PositionedTextLine[];
}

export interface ContainerLabelLayout {
  bounds: Bounds;
  measured: MeasuredText;
}

interface TextToken {
  kind: 'space' | 'word' | 'cjk';
  text: string;
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

function splitGraphemes(text: string): string[] {
  if (text.length === 0) return [];
  if (graphemeSegmenter) {
    const out: string[] = [];
    for (const seg of graphemeSegmenter.segment(text)) {
      out.push(seg.segment);
    }
    return out;
  }
  return Array.from(text);
}

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x309f) || // Hiragana
    (code >= 0x30a0 && code <= 0x30ff) || // Katakana
    (code >= 0x31f0 && code <= 0x31ff) || // Katakana Phonetic Extensions
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0x3000 && code <= 0x303f) || // CJK Symbols & Punctuation
    (code >= 0xff00 && code <= 0xffef) // Halfwidth & Fullwidth Forms
  );
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function tokenizeParagraph(paragraph: string): TextToken[] {
  const graphemes = splitGraphemes(paragraph);
  const tokens: TextToken[] = [];
  let i = 0;

  while (i < graphemes.length) {
    const g = graphemes[i];
    const code = g.codePointAt(0) ?? 0;

    if (isWhitespaceChar(g)) {
      let spaceText = g;
      i += 1;
      while (i < graphemes.length && isWhitespaceChar(graphemes[i])) {
        spaceText += graphemes[i];
        i += 1;
      }
      tokens.push({ kind: 'space', text: spaceText });
      continue;
    }

    if (isCjkCodePoint(code)) {
      tokens.push({ kind: 'cjk', text: g });
      i += 1;
      continue;
    }

    let wordText = g;
    i += 1;
    // Break hyphenated words after '-' so long hyphenated identifiers wrap cleanly.
    if (g !== '-') {
      while (i < graphemes.length) {
        const next = graphemes[i];
        const nextCode = next.codePointAt(0) ?? 0;
        if (isWhitespaceChar(next) || isCjkCodePoint(nextCode)) break;
        wordText += next;
        i += 1;
        if (next === '-') break;
      }
    }
    tokens.push({ kind: 'word', text: wordText });
  }

  return tokens;
}

function findMaxFittingPrefix(
  graphemes: readonly string[],
  startIndex: number,
  maxWidth: number,
  measureWidth: LineWidthMeasurer
): { endIndex: number; text: string; width: number } {
  const minEnd = startIndex + 1;
  let low = minEnd;
  let high = graphemes.length;
  let bestEnd = minEnd;
  let bestText = graphemes[startIndex];
  let bestWidth = measureWidth(bestText);

  if (bestWidth > maxWidth) {
    return { endIndex: bestEnd, text: bestText, width: bestWidth };
  }

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = graphemes.slice(startIndex, mid).join('');
    const width = measureWidth(candidate);
    if (width <= maxWidth) {
      bestEnd = mid;
      bestText = candidate;
      bestWidth = width;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return { endIndex: bestEnd, text: bestText, width: bestWidth };
}

function wrapLongToken(
  tokenText: string,
  maxWidth: number,
  measureWidth: LineWidthMeasurer,
  completedLines: TextLineMetrics[]
): string {
  const graphemes = splitGraphemes(tokenText);
  let idx = 0;

  while (idx < graphemes.length) {
    const fit = findMaxFittingPrefix(graphemes, idx, maxWidth, measureWidth);
    if (fit.endIndex < graphemes.length) {
      completedLines.push({ text: fit.text, width: fit.width });
      idx = fit.endIndex;
    } else {
      return fit.text;
    }
  }

  return '';
}

function wrapParagraph(
  paragraph: string,
  maxWidth: number,
  measureWidth: LineWidthMeasurer
): TextLineMetrics[] {
  if (paragraph.length === 0) {
    return [{ text: '', width: 0 }];
  }

  const fullWidth = measureWidth(paragraph);
  if (fullWidth <= maxWidth) {
    return [{ text: paragraph, width: fullWidth }];
  }

  const tokens = tokenizeParagraph(paragraph);
  const lines: TextLineMetrics[] = [];
  let currentLine = '';
  let pendingSpace = '';

  const flushCurrentLine = (): void => {
    if (currentLine.length > 0) {
      lines.push({ text: currentLine, width: measureWidth(currentLine) });
      currentLine = '';
    }
    pendingSpace = '';
  };

  for (const token of tokens) {
    if (token.kind === 'space') {
      if (currentLine.length === 0) {
        const nextWidth = measureWidth(token.text);
        if (nextWidth <= maxWidth) {
          currentLine = token.text;
        } else {
          const remainder = wrapLongToken(token.text, maxWidth, measureWidth, lines);
          currentLine = remainder;
        }
      } else {
        pendingSpace += token.text;
      }
      continue;
    }

    if (currentLine.length === 0) {
      const tokenWidth = measureWidth(token.text);
      if (tokenWidth <= maxWidth) {
        currentLine = token.text;
      } else {
        currentLine = wrapLongToken(token.text, maxWidth, measureWidth, lines);
      }
      pendingSpace = '';
      continue;
    }

    const candidate = `${currentLine}${pendingSpace}${token.text}`;
    const candidateWidth = measureWidth(candidate);
    if (candidateWidth <= maxWidth) {
      currentLine = candidate;
      pendingSpace = '';
      continue;
    }

    flushCurrentLine();
    const tokenWidth = measureWidth(token.text);
    if (tokenWidth <= maxWidth) {
      currentLine = token.text;
    } else {
      currentLine = wrapLongToken(token.text, maxWidth, measureWidth, lines);
    }
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push({ text: currentLine, width: measureWidth(currentLine) });
  }

  return lines;
}

/**
 * Wrap text into measured lines.
 * Preserves explicit newlines, keeps empty lines, breaks on whitespace and CJK boundaries,
 * and splits oversized words at grapheme boundaries when `maxWidth` is provided.
 */
export function wrapText(
  text: string,
  maxWidth: number | undefined,
  measureWidth: LineWidthMeasurer
): TextLineMetrics[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const paragraphs = normalized.split('\n');
  const shouldWrap = maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0;

  if (!shouldWrap) {
    return paragraphs.map(paragraph => ({
      text: paragraph,
      width: paragraph.length === 0 ? 0 : measureWidth(paragraph)
    }));
  }

  const lines: TextLineMetrics[] = [];
  for (const paragraph of paragraphs) {
    for (const line of wrapParagraph(paragraph, maxWidth, measureWidth)) {
      lines.push(line);
    }
  }
  return lines;
}

/** Build a pure `MeasureEnv` from a single-line width callback. */
export function createTextMeasureEnv(measureWidth: FontLineWidthMeasurer): MeasureEnv {
  return {
    measureText(input: TextMeasureInput): MeasuredText {
      const lines = wrapText(input.text, input.maxWidth, slice =>
        measureWidth(slice, input.font, input.fontSize)
      );
      let maxLineWidth = 0;
      for (const line of lines) {
        if (line.width > maxLineWidth) maxLineWidth = line.width;
      }
      const linePx = input.fontSize * input.lineHeight;
      return {
        width: maxLineWidth,
        height: lines.length * linePx,
        lines
      };
    }
  };
}

/** How wide a text gets before it wraps by itself: about 80 characters. */
const AUTO_WRAP_EMS = 40;

/**
 * Measure a text that is as wide as its longest line. Past `AUTO_WRAP_EMS` it wraps there, and `wrapWidth` says so, unless
 * the text was wider already.
 */
export function measureAutoWidthText(
  input: Omit<TextMeasureInput, 'maxWidth'>,
  currentWidth: number,
  measureText: MeasureEnv['measureText']
): { measured: MeasuredText; wrapWidth?: number } {
  const measured = measureText(input);
  const wrapWidth = input.fontSize * AUTO_WRAP_EMS;
  if (measured.width <= wrapWidth || currentWidth > wrapWidth) return { measured };
  return { measured: measureText({ ...input, maxWidth: wrapWidth }), wrapWidth };
}

/** Compute vertical start Y for content of `contentHeight` inside `box`. */
export function computeVerticalAlignedY(
  box: Bounds,
  contentHeight: number,
  verticalAlign: TextVerticalAlign
): number {
  switch (verticalAlign) {
    case 'top':
      return box.y;
    case 'middle':
      return box.y + (box.height - contentHeight) / 2;
    case 'bottom':
      return box.y + (box.height - contentHeight);
    default: {
      const exhaustive: never = verticalAlign;
      throw new Error(`Unsupported verticalAlign: ${String(exhaustive)}`);
    }
  }
}

/** Compute horizontal start X for a line of `lineWidth` inside `box`. */
export function computeHorizontalAlignedX(
  box: Bounds,
  lineWidth: number,
  align: TextAlign
): number {
  switch (align) {
    case 'left':
      return box.x;
    case 'center':
      return box.x + (box.width - lineWidth) / 2;
    case 'right':
      return box.x + (box.width - lineWidth);
    default: {
      const exhaustive: never = align;
      throw new Error(`Unsupported align: ${String(exhaustive)}`);
    }
  }
}

/** Measure and position text lines within `input.box` according to autoResize and alignments. */
export function layoutText(input: TextLayoutInput, env: MeasureEnv): TextLayoutResult {
  const maxWidth = !input.autoResize && input.box.width > 0 ? input.box.width : undefined;
  const measured = env.measureText({
    text: input.text,
    font: input.font,
    fontSize: input.fontSize,
    lineHeight: input.lineHeight,
    maxWidth
  });

  const lineHeightPx = input.fontSize * input.lineHeight;
  const startY = computeVerticalAlignedY(input.box, measured.height, input.verticalAlign);
  const lines: PositionedTextLine[] = [];
  let minLineX = Infinity;

  for (let i = 0; i < measured.lines.length; i += 1) {
    const line = measured.lines[i];
    const x = computeHorizontalAlignedX(input.box, line.width, input.align);
    const y = startY + i * lineHeightPx;
    if (x < minLineX) minLineX = x;
    lines.push({
      text: line.text,
      width: line.width,
      x,
      y,
      height: lineHeightPx
    });
  }

  const contentX = Number.isFinite(minLineX)
    ? minLineX
    : computeHorizontalAlignedX(input.box, 0, input.align);

  return {
    width: measured.width,
    height: measured.height,
    lineHeightPx,
    contentBounds: {
      x: contentX,
      y: startY,
      width: measured.width,
      height: measured.height
    },
    lines
  };
}

function isElementStyle(value: unknown): value is ElementStyle {
  if (!isRecord(value)) return false;
  return (
    isStrokeColorId(value.stroke) &&
    isFillColorId(value.fill) &&
    typeof value.fillStyle === 'string' &&
    (FILL_STYLES as readonly string[]).includes(value.fillStyle) &&
    typeof value.strokeWidth === 'number' &&
    typeof value.strokeStyle === 'string' &&
    (STROKE_STYLES as readonly string[]).includes(value.strokeStyle) &&
    typeof value.roughness === 'number' &&
    (ROUGHNESS_LEVELS as readonly number[]).includes(value.roughness) &&
    typeof value.corners === 'string' &&
    (CORNER_STYLES as readonly string[]).includes(value.corners)
  );
}

/** Narrow a `WhiteboardElement` (which may be a stripped `UnknownElement`) to `BaseElement`. */
export function isBaseElement(element: WhiteboardElement): element is BaseElement {
  return (
    typeof element.angle === 'number' &&
    Number.isFinite(element.angle) &&
    typeof element.seed === 'number' &&
    Number.isFinite(element.seed) &&
    Array.isArray(element.groupIds) &&
    element.groupIds.every(gid => typeof gid === 'string') &&
    isElementStyle(element.style)
  );
}

/** Return a container element's label text box in **scene coordinates**. */
export function getContainerTextBox(
  container: WhiteboardElement,
  containerDef?: ElementDefinition
): Bounds {
  if (containerDef?.textBox && isBaseElement(container)) {
    const local = containerDef.textBox(container);
    return {
      x: container.x + local.x,
      y: container.y + local.y,
      width: Math.max(0, local.width),
      height: Math.max(0, local.height)
    };
  }

  const padX = Math.min(DEFAULT_CONTAINER_LABEL_PADDING, container.width / 2);
  const padY = Math.min(DEFAULT_CONTAINER_LABEL_PADDING, container.height / 2);
  return {
    x: container.x + padX,
    y: container.y + padY,
    width: Math.max(0, container.width - padX * 2),
    height: Math.max(0, container.height - padY * 2)
  };
}

/** Compute the scene-space point at normalised arc-length `t` (0..1) along a relative polyline. */
export function computeArrowPointAtPosition(
  points: readonly PointTuple[],
  origin: Point,
  t: number
): Point {
  if (points.length === 0) {
    return { x: origin.x, y: origin.y };
  }
  const clampedT = clamp(Number.isFinite(t) ? t : 0.5, 0, 1);
  if (points.length === 1) {
    return { x: origin.x + points[0][0], y: origin.y + points[0][1] };
  }

  const segmentLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a: Point = { x: origin.x + points[i][0], y: origin.y + points[i][1] };
    const b: Point = { x: origin.x + points[i + 1][0], y: origin.y + points[i + 1][1] };
    const len = distanceBetween(a, b);
    segmentLengths.push(len);
    totalLength += len;
  }

  if (totalLength <= 0) {
    return { x: origin.x + points[0][0], y: origin.y + points[0][1] };
  }

  const targetDistance = clampedT * totalLength;
  let traversed = 0;

  for (let i = 0; i < segmentLengths.length; i += 1) {
    const segLen = segmentLengths[i];
    if (traversed + segLen >= targetDistance || i === segmentLengths.length - 1) {
      const a: Point = { x: origin.x + points[i][0], y: origin.y + points[i][1] };
      const b: Point = { x: origin.x + points[i + 1][0], y: origin.y + points[i + 1][1] };
      if (segLen <= 0) return a;
      const localT = clamp((targetDistance - traversed) / segLen, 0, 1);
      return {
        x: a.x + (b.x - a.x) * localT,
        y: a.y + (b.y - a.y) * localT
      };
    }
    traversed += segLen;
  }

  const last = points[points.length - 1];
  return { x: origin.x + last[0], y: origin.y + last[1] };
}

/**
 * Compute the scene bounds for a label inside a box-shaped container.
 * Wraps to the container's textBox width and aligns vertically inside the box.
 */
export function computeContainerLabelLayout(
  label: {
    text: string;
    font: TextFont;
    fontSize: number;
    lineHeight: number;
    verticalAlign: TextVerticalAlign;
  },
  container: WhiteboardElement,
  containerDef: ElementDefinition | undefined,
  env: MeasureEnv
): ContainerLabelLayout {
  const box = getContainerTextBox(container, containerDef);
  const maxWidth = box.width > 0 ? box.width : undefined;
  const measured = env.measureText({
    text: label.text,
    font: label.font,
    fontSize: label.fontSize,
    lineHeight: label.lineHeight,
    maxWidth
  });

  const y = computeVerticalAlignedY(box, measured.height, label.verticalAlign);
  return {
    bounds: {
      x: box.x,
      y,
      width: box.width,
      height: measured.height
    },
    measured
  };
}
