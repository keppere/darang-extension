/**
 * How the text of the request console is read: `METHOD /path?query` on a line of its own, then the body. The worker that
 * sends a request, the check that asks before it and the editor all read it here, so they never see different requests.
 */

export interface ConsoleRequestLine {
  method: string;
  /** Without the slashes around it and without the query string, otherwise as typed. */
  path: string;
  querystring?: string;
}

/** A text without a request line is the body of a search. */
export interface ConsoleRequest extends Partial<ConsoleRequestLine> {
  /** The body as JSON: comments blanked out and `"""` strings written as JSON strings, all else as typed. */
  body: string;
  /** Where the request line starts in the text (0 without one), and where the body does. */
  lineStart: number;
  bodyStart: number;
}

export interface ConsoleBlock {
  raw: string;
  /** Both 1-based. */
  startLine: number;
  endLine: number;
}

export interface ConsoleToken {
  kind: 'request' | 'comment' | 'space' | 'string' | 'rawString' | 'mark' | 'word';
  text: string;
  start: number;
}

const REQUEST_LINE =
  /[^\S\n]*(GET|POST|PUT|DELETE|HEAD)[^\S\n]+([^\s#]+)[^\S\n]*(?:(?:#|\/\/)[^\n]*|\/\*[^\n]*\*\/[^\S\n]*)?(?=\n|$)/iy;

const BODY_TOKENS: ReadonlyArray<[ConsoleToken['kind'], RegExp]> = [
  ['space', /\s+/y],
  ['rawString', /"""[\s\S]*?(?:"""|$)/y],
  ['string', /"(?:[^"\\\n]|\\[^\n])*"?/y],
  ['comment', /\/\*[\s\S]*?(?:\*\/|$)|(?:#|\/\/)[^\n]*/y],
  ['mark', /[{}[\]:,]/y],
  ['word', /[^\s"{}[\]:,#/]+|\//y]
];

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Cuts the text into tokens, which joined are the text again. A request line is one token. */
export function consoleTokens(text: string): ConsoleToken[] {
  const tokens: ConsoleToken[] = [];
  let at = 0;
  let startsLine = true;
  while (at < text.length) {
    const request: RegExpExecArray | null = startsLine ? matchAt(REQUEST_LINE, text, at) : null;
    let token: ConsoleToken | undefined;
    if (request) {
      token = { kind: 'request', text: request[0], start: at };
    } else {
      for (const [kind, pattern] of BODY_TOKENS) {
        const match = matchAt(pattern, text, at);
        if (!match) continue;
        token = { kind, text: match[0], start: at };
        break;
      }
    }
    // Every character is matched by one of the patterns.
    if (!token) throw new Error(`The console text cannot be read at position ${at}.`);
    if (token.kind === 'space') {
      // Up to the last line break only, so the next line is looked at from its start.
      const lineEnd = token.text.lastIndexOf('\n');
      if (lineEnd !== -1) token.text = token.text.slice(0, lineEnd + 1);
    }
    startsLine = token.kind === 'space' && token.text.endsWith('\n');
    tokens.push(token);
    at += token.text.length;
  }
  return tokens;
}

/** Reads one request line, or `null` when the line is none. */
export function parseConsoleRequestLine(line: string): ConsoleRequestLine | null {
  const match = matchAt(REQUEST_LINE, line.trim(), 0);
  if (!match) return null;
  const queryAt = match[2].indexOf('?');
  const path = queryAt === -1 ? match[2] : match[2].slice(0, queryAt);
  return {
    method: match[1].toUpperCase(),
    path: path.replace(/^\/+|\/+$/g, ''),
    querystring: queryAt === -1 ? undefined : match[2].slice(queryAt + 1) || undefined
  };
}

function bodyText(token: ConsoleToken): string {
  // Blanks keep the places that a JSON error names.
  if (token.kind === 'comment') return token.text.replace(/[^\n]/g, ' ');
  if (token.kind === 'rawString' && token.text.length >= 6 && token.text.endsWith('"""')) {
    return JSON.stringify(token.text.slice(3, -3));
  }
  return token.text;
}

/** Reads one request. A second request line in the text is part of its body, which then is not JSON. */
export function parseConsoleRequest(text: string): ConsoleRequest {
  const tokens = consoleTokens(text);
  const first = tokens.findIndex(({ kind }) => kind !== 'space' && kind !== 'comment');
  const line = tokens[first]?.kind === 'request' ? tokens[first] : undefined;
  const bodyTokens = line ? tokens.slice(first + 1) : tokens;
  return {
    ...(line && parseConsoleRequestLine(line.text)),
    body: bodyTokens.map(bodyText).join(''),
    lineStart: line?.start ?? 0,
    bodyStart: line ? line.start + line.text.length : 0
  };
}

/** Whether it is a plain search of all indexes or of those it names, and not `_search/scroll` and the like. */
export function isSearchPath(path: string | undefined): boolean {
  return path === undefined || /^(?:[^/]+\/)?_search$/i.test(path);
}

/** Whether the body is one JSON value per line, and so cannot be written over more or fewer lines. */
export function takesJsonLines(path: string | undefined): boolean {
  return path !== undefined && /(?:^|\/)(?:_bulk|_msearch|_msearch\/template)$/i.test(path);
}

/** The lines of such a body as the server wants them: no blank ones, and a line break after the last. */
export function jsonLines(body: string): string {
  const lines = body.split(/\r?\n/).filter(line => line.trim() !== '');
  return lines.map(line => `${line}\n`).join('');
}

/** The query string with the parameter set once. Everything else in it stays as typed. */
export function withQueryParameter(
  querystring: string | undefined,
  name: string,
  value: string | undefined
): string | undefined {
  const kept = (querystring ?? '').split('&').filter(part => part && queryName(part) !== name);
  if (value !== undefined) kept.push(`${name}=${encodeURIComponent(value)}`);
  return kept.join('&') || undefined;
}

export function queryParameter(querystring: string | undefined, name: string): string | undefined {
  // Of a repeated parameter the server takes the last one.
  return new URLSearchParams(querystring).getAll(name).at(-1);
}

function queryName(part: string): string | undefined {
  return new URLSearchParams(part).keys().next().value;
}

type LineKind = 'request' | 'content' | 'empty';

function lineKinds(text: string): LineKind[] {
  const kinds: LineKind[] = [];
  let line = 0;
  for (const token of consoleTokens(text)) {
    const lastLine = line + token.text.split('\n').length - 1;
    // A comment that begins behind something else goes on belonging to it on its next lines.
    const isTrailing = token.kind === 'comment' && (kinds[line] ?? 'empty') !== 'empty';
    for (let at = line; at <= lastLine; at++) {
      const isEmpty = token.kind === 'space' || (token.kind === 'comment' && !isTrailing);
      if (isEmpty) kinds[at] ??= 'empty';
      else if (kinds[at] !== 'request')
        kinds[at] = token.kind === 'request' ? 'request' : 'content';
    }
    line = lastLine;
  }
  return kinds;
}

/**
 * Splits the text into its requests: each goes from its request line to the next one. Blank and comment lines directly
 * above a request line belong to that request, as in Kibana, and not to the one before.
 */
export function splitConsoleBlocks(text: string): ConsoleBlock[] {
  const kinds = lineKinds(text);
  const lines = text.split('\n');
  const starts: number[] = [];
  let emptyFrom: number | undefined;
  kinds.forEach((kind, at) => {
    if (kind === 'empty') {
      emptyFrom ??= at;
      return;
    }
    if (kind === 'request' || starts.length === 0) starts.push(emptyFrom ?? at);
    emptyFrom = undefined;
  });
  return starts.map((start, n) => {
    const end = starts[n + 1] ?? lines.length;
    return { raw: lines.slice(start, end).join('\n').trim(), startLine: start + 1, endLine: end };
  });
}

/** The request on a line, else the last one before it, else the first. */
export function consoleBlockAtLine(
  text: string,
  lineNumber: number
): { text: string; startLine?: number; endLine?: number } {
  const blocks = splitConsoleBlocks(text);
  const block = blocks.filter(({ startLine }) => startLine <= lineNumber).at(-1) ?? blocks.at(0);
  if (!block) return { text: text.trim() };
  return { text: block.raw, startLine: block.startLine, endLine: block.endLine };
}
