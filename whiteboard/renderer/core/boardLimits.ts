import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import { WHITEBOARD_LIMITS } from '@ext/whiteboard/shared/parse';

const count = (value: number): string => value.toLocaleString('en-US');

export function textLimitProblem(characters: number): string | undefined {
  const limit = WHITEBOARD_LIMITS.maxTextLength;
  if (characters <= limit) return undefined;
  return `The text has ${count(characters)} characters. A text on a whiteboard can have up to ${count(limit)}.`;
}

export function clipboardLimitProblem(characters: number): string | undefined {
  const limit = WHITEBOARD_LIMITS.maxInputLength;
  if (characters <= limit) return undefined;
  return `The clipboard has ${count(characters)} characters. A whiteboard can paste up to ${count(limit)}.`;
}

export function savedSizeProblem(characters: number): string | undefined {
  const limit = WHITEBOARD_LIMITS.maxInputLength;
  if (characters <= limit) return undefined;
  return `The whiteboard takes ${count(characters)} characters to save. The most is ${count(limit)}.`;
}

export function elementLimitProblem(elements: number): string | undefined {
  const limit = WHITEBOARD_LIMITS.maxElements;
  if (elements <= limit) return undefined;
  return `The whiteboard would have ${count(elements)} elements. It can have up to ${count(limit)}.`;
}

function pointLimitProblem(points: number): string | undefined {
  const limit = WHITEBOARD_LIMITS.maxPointsPerElement;
  if (points <= limit) return undefined;
  return `The line has ${count(points)} points. A line on a whiteboard can have up to ${count(limit)}.`;
}

/**
 * Why the change from `before` to `after` cannot be kept: a board past one of these limits is saved but never opens again.
 * Elements that do not change are not looked at.
 */
export function findLimitProblem(
  before: readonly WhiteboardElement[],
  after: readonly WhiteboardElement[]
): string | undefined {
  if (after.length > before.length) {
    const problem = elementLimitProblem(after.length);
    if (problem) return problem;
  }
  const unchanged = new Set(before);
  for (const element of after) {
    if (unchanged.has(element)) continue;
    const problem =
      ('text' in element ? textLimitProblem(element.text.length) : undefined) ??
      ('points' in element ? pointLimitProblem(element.points.length) : undefined);
    if (problem) return problem;
  }
  return undefined;
}
