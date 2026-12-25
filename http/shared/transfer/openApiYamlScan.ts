import { MAX_IMPORT_DEPTH } from './bounds';
import { skipQuotedString } from './openApiSniff';

export const MAX_YAML_NODES = 500_000;

function skipBlockScalarContent(
  text: string,
  lineEnd: number,
  baseIndent: number,
  headerEnd: number
): number {
  let explicitIndent = -1;
  for (let i = headerEnd; i < lineEnd; i++) {
    const ch = text.charCodeAt(i);
    if (ch >= 49 && ch <= 57) {
      explicitIndent = ch - 48;
      break;
    }
  }
  const minIndent = explicitIndent > 0 ? baseIndent + explicitIndent : baseIndent + 1;
  let pos = lineEnd < text.length ? lineEnd + 1 : text.length;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? text.length : nl;
    let p = pos;
    while (p < end && text.charCodeAt(p) === 32) p++;
    const contentEnd = end > p && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
    if (p < contentEnd && p - pos < minIndent) return pos;
    pos = nl === -1 ? text.length : nl + 1;
  }
  return pos;
}

function isDocMarkerAt(text: string, pos: number, end: number, marker: string): boolean {
  if (pos + 3 > end) return false;
  if (
    text.charCodeAt(pos) !== marker.charCodeAt(0) ||
    text.charCodeAt(pos + 1) !== marker.charCodeAt(1) ||
    text.charCodeAt(pos + 2) !== marker.charCodeAt(2)
  ) {
    return false;
  }
  if (pos + 3 === end) return true;
  const next = text.charCodeAt(pos + 3);
  return next === 32 || next === 9 || next === 13;
}

const TOO_LARGE = 'The YAML document is too large to import.';
const TOO_DEEP = 'The OpenAPI document is nested too deeply.';

const isGap = (ch: string): boolean =>
  ch === '' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
const isFlowMark = (ch: string): boolean => ch !== '' && ',[]{}'.includes(ch);

interface ScanState {
  flowDepth: number;
  nodes: number;
  /** The columns of the open block collections. */
  indents: number[];
}

function enterBlock(indents: number[], column: number): void {
  while (indents.length > 0 && column < indents[indents.length - 1]) indents.pop();
  if (indents.length === 0 || column > indents[indents.length - 1]) indents.push(column);
}

/**
 * Counts the nodes from `from` to the end of the line. Brackets and quotes mean something only where a value can begin:
 * in the middle of plain text they are text. `jumpTo` is where to go on when a value ends on a later line.
 */
function scanYamlLine(
  source: string,
  from: number,
  lineStart: number,
  lineEnd: number,
  state: ScanState
): { error?: string; jumpTo?: number } {
  const { indents } = state;
  // What goes on after a quoted text over several lines is not the start of a value.
  let isStart = from === lineStart;
  let nodeColumn = isStart ? undefined : -1;
  let isAfterQuote = !isStart;
  let i = from;
  while (i < lineEnd) {
    const ch = source[i];
    const isFlow = state.flowDepth > 0;
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '#' && (i === lineStart || isGap(source[i - 1]))) break;
    if (isStart) nodeColumn ??= i - lineStart;
    const wasAfterQuote = isAfterQuote;
    isAfterQuote = false;

    if (isStart && (ch === '"' || ch === "'")) {
      i = skipQuotedString(source, i, source.length, ch === "'");
      if (i > lineEnd) return { jumpTo: i };
      isStart = false;
      isAfterQuote = true;
      continue;
    }
    if (isStart && (ch === '&' || ch === '!')) {
      while (i < lineEnd && !isGap(source[i]) && !(isFlow && isFlowMark(source[i]))) i++;
      continue;
    }
    if (isStart && !isFlow && (ch === '|' || ch === '>')) {
      return {
        jumpTo: skipBlockScalarContent(source, lineEnd, indents[indents.length - 1] ?? -1, i + 1)
      };
    }

    const isFollowedByGap = i + 1 >= lineEnd || isGap(source[i + 1]);
    const isKeyEnd =
      ch === ':' && (isFollowedByGap || (isFlow && (wasAfterQuote || isFlowMark(source[i + 1]))));
    const isEntry = isStart && !isFlow && (ch === '-' || ch === '?') && isFollowedByGap;
    if ((ch === '[' || ch === '{') && (isFlow || isStart)) {
      state.flowDepth++;
      state.nodes++;
      isStart = true;
    } else if (isFlow && ch === ',') {
      state.nodes++;
      isStart = true;
    } else if (isFlow && (ch === ']' || ch === '}')) {
      state.flowDepth--;
      isStart = false;
    } else if (isKeyEnd || isEntry) {
      state.nodes++;
      if (!isFlow && nodeColumn !== undefined && nodeColumn >= 0) enterBlock(indents, nodeColumn);
      isStart = true;
      nodeColumn = undefined;
    } else {
      isStart = false;
    }
    if (state.nodes > MAX_YAML_NODES) return { error: TOO_LARGE };
    if (state.flowDepth + indents.length > MAX_IMPORT_DEPTH) return { error: TOO_DEEP };
    i++;
  }
  return {};
}

/**
 * Linear pre-scan over YAML text that rejects multi-document streams, excessive nesting,
 * and huge node counts before `yaml` allocates any AST or CST objects.
 */
export function prescanYaml(source: string): string | undefined {
  const len = source.length;
  const state: ScanState = { flowDepth: 0, nodes: 0, indents: [] };
  let docStarts = 0;
  let sawContent = false;
  let sawDocEnd = false;
  let pos = 0;

  while (pos < len) {
    // A value can end in the middle of a line.
    const isLineStart = pos === 0 || source[pos - 1] === '\n';
    const lineStart = isLineStart ? pos : source.lastIndexOf('\n', pos - 1) + 1;
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const rawEnd = lineEnd > pos && source.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    let i = pos;
    while (i < rawEnd && source.charCodeAt(i) === 32) i++;
    const indent = i - pos;
    const nextPos = nl === -1 ? len : nl + 1;

    if (i >= rawEnd || source.charCodeAt(i) === 35) {
      pos = nextPos;
      continue;
    }
    if (isLineStart && state.flowDepth === 0 && indent === 0) {
      if (isDocMarkerAt(source, i, rawEnd, '---')) {
        if (sawContent || docStarts > 0) {
          return 'Expected a single OpenAPI document, not a multi-document YAML stream.';
        }
        docStarts++;
        pos = nextPos;
        continue;
      }
      if (isDocMarkerAt(source, i, rawEnd, '...')) {
        if (sawContent) sawDocEnd = true;
        pos = nextPos;
        continue;
      }
      if (source.charCodeAt(i) === 37 && !sawContent) {
        pos = nextPos;
        continue;
      }
    }
    if (sawDocEnd) {
      return 'Expected a single OpenAPI document, not a multi-document YAML stream.';
    }
    sawContent = true;

    const lineRes = scanYamlLine(source, pos, lineStart, lineEnd, state);
    if (lineRes.error) return lineRes.error;
    pos = lineRes.jumpTo !== undefined ? lineRes.jumpTo : nextPos;
  }
  return undefined;
}
