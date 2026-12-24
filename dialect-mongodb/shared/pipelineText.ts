// ──────────────────────────────────────────────
// pipelineText.ts: the builder's stages as one text and back. A disabled stage is a comment that reads back as a disabled
// stage. The reader splits the array itself instead of parsing it whole, so one broken stage does not lose the others.
// ──────────────────────────────────────────────

import { MAX_SCRIPT_BYTES, type MongoScriptProblem } from './mongoScript';
import { problemAt, readStageBody, type PipelineStage } from './pipelineStages';

export interface PipelineTextProblem extends MongoScriptProblem {
  /** Absent for a problem between the stages. */
  readonly stageId?: string;
}

export type PipelineTextResult =
  | {
      readonly ok: true;
      readonly stages: readonly PipelineStage[];
      /** Positions count from the start of the text. A disabled stage is a comment, so it has none here. */
      readonly problems: readonly PipelineTextProblem[];
    }
  /** The text is no pipeline at all; the caller keeps the stages it has. */
  | { readonly ok: false; readonly problem: MongoScriptProblem };

/** The server's own limit. Finding where a broken stage ends can take the whole text, so their number is bounded. */
const MAX_STAGES = 1000;

const INDENT = '  ';
const LINE_BREAK_RE = /\r\n?|\n/;
/** Every character that ends a comment in JavaScript. */
const LINE_END_RE = /[\r\n\u2028\u2029]/;
/** A stage at the start of a line: what tells a disabled stage from a comment, and where reading resumes. */
const STAGE_START = String.raw`\{\s*(?:\$\w+|"\$\w+"|'\$\w+')\s*:`;
const COMMENTED_STAGE_RE = new RegExp(String.raw`[ \t]*(?=${STAGE_START})`, 'y');
const RESUME_RE = new RegExp(String.raw`^([ \t]*)(?:${STAGE_START}|//|\])`, 'gm');
const OPERATOR_RE = /\s*(?:(\$\w+)|"(\$\w+)"|'(\$\w+)')\s*:\s*/y;

// ── Writing ──

export function writePipelineText(stages: readonly PipelineStage[]): string {
  if (stages.length === 0) return '[]';
  const lines = stages.flatMap((stage, at) => {
    const separator = at < stages.length - 1 ? ',' : '';
    const text = `${stageText(stage)}${separator}`.split(LINE_BREAK_RE);
    return [
      ...(stage.comment?.split(LINE_BREAK_RE).map(commented) ?? []),
      ...(stage.enabled ? text : text.map(commented))
    ].map(line => (line === '' ? '' : INDENT + line));
  });
  return `[\n${lines.join('\n')}\n]`;
}

/** U+2028 and U+2029 end a comment in JavaScript, which would bring the rest of the line back to life. */
function commented(line: string): string {
  const safe = line.replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  return safe === '' ? '//' : `// ${safe}`;
}

function stageText(stage: PipelineStage): string {
  const body = stage.body.trim();
  // The closing bracket must not end up inside a comment on the body's last line.
  const beforeEnd = lastLine(body).includes('//') ? '\n' : ' ';
  return stage.operator === '' ? body : `{ ${stage.operator}: ${body}${beforeEnd}}`;
}

function lastLine(text: string): string {
  return text.slice(text.lastIndexOf('\n') + 1);
}

// ── Reading ──

/**
 * Stages that were in `previous` keep their id, also when they moved or their text changed a little; `createId` names the
 * new ones.
 */
export function readPipelineText(
  text: string,
  previous: readonly PipelineStage[],
  createId: () => string
): PipelineTextResult {
  if (text.length > MAX_SCRIPT_BYTES) {
    return { ok: false, problem: problemAt(text, 'The text is longer than 1 MB', 0, 0) };
  }
  const reader = new PipelineReader(text);
  if (!reader.read()) {
    const message = 'A pipeline is a list of stages: [{ $match: { … } }, …]';
    return { ok: false, problem: problemAt(text, message, 0, text.length) };
  }
  if (reader.stages.length > MAX_STAGES) {
    const message = `A pipeline has at most ${MAX_STAGES} stages`;
    return { ok: false, problem: problemAt(text, message, 0, text.length) };
  }
  const ids = matchIds(reader.stages, previous, createId);
  return {
    ok: true,
    stages: reader.stages.map((stage, at) => ({ id: ids[at], ...stage })),
    problems: reader.problems.map(({ stageAt, ...problem }) =>
      stageAt === undefined ? problem : { ...problem, stageId: ids[stageAt] }
    )
  };
}

type StageDraft = Omit<PipelineStage, 'id' | 'comment'> & { comment?: string };

interface DraftProblem extends MongoScriptProblem {
  readonly stageAt?: number;
}

interface Comment {
  readonly text: string;
  /** On the line of the code before it. */
  readonly trailing: boolean;
}

class PipelineReader {
  readonly stages: StageDraft[] = [];
  readonly problems: DraftProblem[] = [];
  /** Comment lines that belong to the next stage. */
  private pending: string[] = [];

  constructor(private readonly text: string) {}

  /** False when the text does not start with a list. */
  read(): boolean {
    const { text } = this;
    let at = this.skipComments(0);
    if (text[at] !== '[') return false;
    at = this.skipComments(at + 1);
    let needsComma = false;
    while (at < text.length && text[at] !== ']' && this.stages.length <= MAX_STAGES) {
      if (text[at] === ',') {
        if (!needsComma) this.report('A stage is missing before this comma', at, at + 1);
        needsComma = false;
        at = this.skipComments(at + 1);
        continue;
      }
      if (needsComma) this.report('A comma is missing before this stage', at, at);
      const element = findElement(text, at, true);
      this.addEnabled(at, element);
      needsComma = true;
      at = this.skipComments(element.end);
    }
    if (at >= text.length) this.report('The list is not closed: "]" is missing', at, at);
    else this.readEnd(at + 1);
    this.attachToLast(this.pending);
    return true;
  }

  private readEnd(start: number): void {
    let at = this.skipComments(start);
    if (this.text[at] === ';') at = this.skipComments(at + 1);
    if (at < this.text.length) {
      this.report('Only the list of stages can stand here', at, this.text.length);
    }
  }

  private report(message: string, start: number, end: number, stageAt?: number): void {
    this.problems.push({ ...problemAt(this.text, message, start, end), stageAt });
  }

  private addEnabled(start: number, element: Element): void {
    const stageAt = this.stages.length;
    const parts = stageParts(this.text, start, element);
    this.addStage(parts, true);
    if (parts.operator === '') {
      const message = 'A stage is an object with one operator, as in { $match: { … } }';
      this.report(message, start, element.end, stageAt);
      return;
    }
    const body = readStageBody(this.text.slice(parts.bodyStart, parts.bodyEnd));
    if (!body.ok) {
      const { message, start: from, end: to } = body.problem;
      this.report(message, parts.bodyStart + from, parts.bodyStart + to, stageAt);
    } else if (!element.closed) {
      this.report('The stage is not closed: "}" is missing', element.end, element.end, stageAt);
    }
  }

  private addStage(parts: StageParts, enabled: boolean): void {
    this.pending.push(...parts.comments.flatMap(comment => comment.text.split('\n')));
    const comment = commentText(this.pending);
    this.pending = [];
    const { operator, body } = parts;
    this.stages.push({ operator, body, enabled, ...(comment ? { comment } : {}) });
  }

  /** Reads the comments from `start` on, disabled stages among them, and returns where code goes on. */
  private skipComments(start: number): number {
    const { comments, next } = readTrivia(this.text, start);
    for (const comment of comments) this.readComment(comment);
    return next;
  }

  private readComment({ text, trailing }: Comment): void {
    let at = 0;
    while (at < text.length && this.stages.length <= MAX_STAGES) {
      COMMENTED_STAGE_RE.lastIndex = at;
      const indent = COMMENTED_STAGE_RE.exec(text);
      if (indent) {
        const start = at + indent[0].length;
        const element = findElement(text, start, false);
        this.addStage(stageParts(text, start, element), false);
        at = element.end + (/^\s*,?[ \t]*\n?/.exec(text.slice(element.end))?.[0].length ?? 0);
        continue;
      }
      const lineEnd = endOfLine(text, at);
      const line = text.slice(at, lineEnd);
      if (trailing && this.stages.length > 0) this.attachToLast([line]);
      else this.pending.push(line);
      at = lineEnd + 1;
    }
  }

  private attachToLast(lines: readonly string[]): void {
    const last = this.stages.at(-1);
    const comment = commentText([last?.comment ?? '', ...lines]);
    if (last && comment) last.comment = comment;
  }
}

function commentText(lines: readonly string[]): string {
  return lines
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

function endOfLine(text: string, from: number): number {
  const at = text.slice(from).search(LINE_END_RE);
  return at === -1 ? text.length : from + at;
}

/** White space and comments. Line comments below each other are one comment, since a disabled stage spans lines. */
function readTrivia(text: string, start: number): { comments: Comment[]; next: number } {
  const comments: Comment[] = [];
  let run: string[] = [];
  let at = start;
  let trailing = start > 0;
  const endRun = () => {
    if (run.length > 0) comments.push({ text: run.join('\n'), trailing: false });
    run = [];
  };
  /** A comment between two stages of one line belongs to the one it stands before. */
  const settle = (next: number) => {
    const leads = trailing && next < text.length && !/[,\]]/.test(text[next]);
    return leads ? comments.map(comment => ({ ...comment, trailing: false })) : comments;
  };
  for (;;) {
    const space = spaceEnd(text, at);
    if (/[\r\n]/.test(text.slice(at, space))) trailing = false;
    at = space;
    if (text.startsWith('//', at)) {
      const end = endOfLine(text, at);
      const line = text.slice(at + 2, end).replace(/^ /, '');
      if (trailing) comments.push({ text: line, trailing });
      else run.push(line);
      at = end;
    } else if (text.startsWith('/*', at)) {
      endRun();
      const close = text.indexOf('*/', at + 2);
      const end = close === -1 ? text.length : close;
      const content = text
        .slice(at + 2, end)
        .trim()
        .split(LINE_BREAK_RE)
        .join('\n');
      comments.push({ text: content, trailing });
      at = close === -1 ? end : close + 2;
    } else {
      endRun();
      return { comments: settle(at), next: at };
    }
  }
}

function spaceEnd(text: string, start: number): number {
  let at = start;
  while (at < text.length && /\s/.test(text[at])) at++;
  return at;
}

// ── Finding one stage ──

interface Element {
  /** After its last character, comments behind it not included. */
  readonly end: number;
  /** False when its brackets do not match. */
  readonly closed: boolean;
}

const CLOSING: Readonly<Record<string, string>> = { '{': '}', '[': ']', '(': ')' };

function findElement(text: string, start: number, inList: boolean): Element {
  const expected: string[] = [];
  let end = start;
  let at = start;
  while (at < text.length) {
    const char = text[at];
    // A bracket that opens after the stage is the next one, with the comma forgotten.
    const isNext = char === ',' || char === ']' || (char === '{' && end > start);
    if (expected.length === 0 && isNext) return { end, closed: true };
    if (char === '/' && (text[at + 1] === '/' || text[at + 1] === '*')) {
      at = commentEnd(text, at);
      continue;
    }
    if (char in CLOSING) expected.push(CLOSING[char]);
    else if (char === '}' || char === ']' || char === ')') {
      if (expected.length > 0 && expected.pop() !== char) return brokenElement(text, start, inList);
      if (expected.length === 0 && !inList) return { end: at + 1, closed: true };
    }
    at = char === '"' || char === "'" || char === '/' ? literalEnd(text, at) : at + 1;
    if (!/\s/.test(char)) end = at;
  }
  return expected.length > 0 ? brokenElement(text, start, inList) : { end, closed: true };
}

function commentEnd(text: string, at: number): number {
  if (text[at + 1] === '/') return endOfLine(text, at);
  const close = text.indexOf('*/', at + 2);
  return close === -1 ? text.length : close + 2;
}

/** The end of a string or a regular expression. One that is not closed ends with its line. */
function literalEnd(text: string, start: number): number {
  const quote = text[start];
  let inClass = false;
  for (let at = start + 1; at < text.length; at++) {
    const char = text[at];
    if (char === '\n' || char === '\r') return at;
    if (char === '\\') at++;
    else if (char === quote && !inClass) return at + 1;
    else if (quote === '/' && char === '[') inClass = true;
    else if (quote === '/' && char === ']') inClass = false;
  }
  return text.length;
}

/**
 * Where a stage with unmatched brackets stops: before the next line that starts a stage or ends the list and is not
 * indented deeper than a stage, as a pipeline inside `$lookup` would be. Without such a line, the rest belongs to it.
 */
function brokenElement(text: string, start: number, inList: boolean): Element {
  const depth = Math.max(start - lineStart(text, start), INDENT.length);
  RESUME_RE.lastIndex = endOfLine(text, start);
  let next = text.length;
  for (let match = RESUME_RE.exec(text); match; match = RESUME_RE.exec(text)) {
    if (match[1].length > depth) continue;
    next = match.index;
    break;
  }
  const rest = text.slice(start, next).trimEnd();
  const listEnd = inList && next === text.length ? /\]\s*;?$/.exec(rest) : null;
  const own = (listEnd ? rest.slice(0, listEnd.index) : rest).replace(/[\s,]+$/, '');
  return { end: start + Math.max(own.length, 1), closed: false };
}

function lineStart(text: string, at: number): number {
  return Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1;
}

// ── One stage's operator and body ──

interface StageParts {
  readonly operator: string;
  readonly body: string;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  /** Comments between the bracket and the operator. */
  readonly comments: readonly Comment[];
}

function stageParts(text: string, start: number, element: Element): StageParts {
  const { comments, next } = readTrivia(text, start + 1);
  OPERATOR_RE.lastIndex = next;
  const match = text[start] === '{' ? OPERATOR_RE.exec(text) : null;
  if (!match || OPERATOR_RE.lastIndex > element.end) {
    const body = unindented(text, start, element.end);
    return { operator: '', body, bodyStart: start, bodyEnd: element.end, comments: [] };
  }
  const bodyStart = next + match[0].length;
  let raw = text.slice(bodyStart, element.end).replace(/\}$/, '').trimEnd();
  // `{ $limit: 5, }` is fine in JavaScript; the comma is not part of the value.
  if (element.closed && !lastLine(raw).includes('//')) raw = raw.replace(/\s*,$/, '');
  const bodyEnd = bodyStart + raw.length;
  return {
    operator: match[1] ?? match[2] ?? match[3],
    body: unindented(text, bodyStart, bodyEnd),
    bodyStart,
    bodyEnd,
    comments
  };
}

/** The text with the indentation of its first line taken off the others, which undoes what the writer adds. */
function unindented(text: string, start: number, end: number): string {
  const indent = /^[ \t]*/.exec(text.slice(lineStart(text, start), start))?.[0].length ?? 0;
  const [first, ...others] = text.slice(start, end).split(LINE_BREAK_RE);
  const shorter = others.map(line => {
    const own = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    return line.slice(Math.min(own, indent));
  });
  return [first, ...shorter].join('\n');
}

// ── Stable ids ──

function matchIds(
  stages: readonly StageDraft[],
  previous: readonly PipelineStage[],
  createId: () => string
): string[] {
  const ids: (string | undefined)[] = stages.map(() => undefined);
  const free = new Set(previous);
  const match = (isSame: (stage: StageDraft, old: PipelineStage, at: number) => boolean) => {
    stages.forEach((stage, at) => {
      if (ids[at] !== undefined) return;
      const old = [...free].find(candidate => isSame(stage, candidate, at));
      if (!old) return;
      ids[at] = old.id;
      free.delete(old);
    });
  };
  const sameContent = (stage: StageDraft, old: PipelineStage) =>
    stage.operator === old.operator && stage.body === old.body.trim();
  match((stage, old) => sameContent(stage, old) && stage.enabled === old.enabled);
  match(sameContent);
  match((stage, old) => stage.operator === old.operator);
  match((_stage, old, at) => previous[at] === old);
  return ids.map(id => id ?? createId());
}
