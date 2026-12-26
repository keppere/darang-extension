import type { HttpField } from './collection.types';
import {
  encodeMarked,
  fromSegment,
  joinMarked,
  plainText,
  secretNamesIn,
  segmentsOf,
  withSpans,
  type MarkedText
} from './markedText';
import { encodeUrlValue, percentEncode } from './percentEncoding';
import {
  fillParts,
  fillText,
  type FilledPart,
  type FillProblem,
  type Filled,
  type VariableScope
} from './variables';

export interface FilledUrl {
  /** Exactly what `new URL(url.text).href` gives, so the marks fit what is sent. It has no fragment. */
  url: MarkedText;
  origin: string;
}

const MAX_HEAD_LENGTH = 2048;
/** The scheme and authority, up to where the path starts. */
const HEAD = /^[^/?#\\]*:\/\/[^/?#\\]*/;
/** What a value may put inside the host: nothing that ends it, or moves what comes before it. A scheme takes no colon. */
const HOST_VALUE = /^[\p{L}\p{N}.\-:[\]]*$/u;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;
/** What every URL parser leaves out, wherever it stands. */
const LEFT_OUT = /[\t\r\n]/g;
/** So that `file:/x`, or a mistyped `https:/a` or `https:80`, never becomes a host. Any other name may have a port. */
const SCHEME = /^(?:(?:https?|wss?):|[^/?#\\[]*:(?!\d))/i;
const DEFAULT_SCHEME = 'http://';

const NOT_PATH_SAFE = /[^A-Za-z0-9\-._~!$&'()*+,;=:@%/|[\]]+/g;
const NOT_QUERY_SAFE = /[^A-Za-z0-9\-._~!$&()*+,;=:@%/?|[\]]+/g;

interface PathPiece {
  text: MarkedText;
  isValue: boolean;
}

/**
 * Builds a URL piece by piece. The template's own text shapes it, and so does the own text of a variable that opens it,
 * which may hold a whole base URL. Everything else is a value, encoded for the place it lands in: other variables, those
 * inside a base URL, and every secret.
 */
class UrlBuilder {
  readonly problems: FillProblem[] = [];
  private place: 'head' | 'path' | 'query' | 'fragment' = 'head';
  private head: string;
  private readonly path: PathPiece[] = [];
  private readonly query: MarkedText[] = [];

  /** `scheme` is what the URL starts with when its own text names none. */
  constructor(private readonly scheme: '' | typeof DEFAULT_SCHEME) {
    this.head = scheme;
  }

  add(part: FilledPart): void {
    const opensUrl = this.place === 'head' && this.head === this.scheme;
    for (const { path, content } of part) {
      const isSyntax = path.length === 0 || (path.length === 1 && opensUrl);
      for (const segment of segmentsOf(content)) {
        if (isSyntax && segment.names.length === 0) this.addSyntax(segment.text);
        else if (this.place === 'head') this.addToHost(segment.text, segment.names, path.at(-1));
        else this.addValue(fromSegment(segment));
      }
    }
  }

  addParameter(name: MarkedText, value: MarkedText): void {
    const last = this.query.at(-1)?.text.at(-1);
    const separator = this.query.length === 0 ? '?' : last === '?' || last === '&' ? '' : '&';
    this.query.push(
      plainText(separator),
      encodeMarked(name, encodeUrlValue),
      plainText('='),
      encodeMarked(value, encodeUrlValue)
    );
  }

  build(isSocket: boolean): Filled<FilledUrl> {
    if (this.problems.length > 0) return { ok: false, problems: this.problems };
    if (this.place === 'head' && !HEAD.test(this.head)) return failed({ kind: 'invalid-url' });
    // A WebSocket starts as a request.
    const base = parseHead(isSocket ? this.head.replace(/^ws(s?):/i, 'http$1:') : this.head);
    if (!base.ok) return base;
    if (this.hasDotSegmentFromValue()) return failed({ kind: 'dot-segment' });

    const path = joinMarked(this.path.map(piece => piece.text));
    const url = joinMarked([
      plainText(base.value),
      path.text === '' ? plainText('/') : path,
      ...this.query
    ]);
    return { ok: true, value: { url: asParsed(url, base.value), origin: base.value } };
  }

  private addSyntax(text: string): void {
    let rest = text.replace(LEFT_OUT, '');
    if (this.place === 'head') {
      const candidate = this.head + rest;
      const head = HEAD.exec(candidate)?.[0];
      if (head === undefined || head.length === candidate.length) {
        this.extendHead(candidate);
        return;
      }
      this.extendHead(head);
      this.place = 'path';
      rest = candidate.slice(head.length);
    }
    if (this.place === 'path') {
      const end = rest.search(/[?#]/);
      const path = end === -1 ? rest : rest.slice(0, end);
      this.path.push({
        text: plainText(percentEncode(path.replaceAll('\\', '/'), NOT_PATH_SAFE)),
        isValue: false
      });
      if (end === -1) return;
      this.place = 'query';
      rest = rest.slice(end);
    }
    if (this.place === 'query') {
      const end = rest.indexOf('#');
      const query = end === -1 ? rest : rest.slice(0, end);
      if (query !== '') this.query.push(plainText(percentEncode(query, NOT_QUERY_SAFE)));
      if (end !== -1) this.place = 'fragment';
    }
  }

  private addToHost(text: string, names: readonly string[], variable: string | undefined): void {
    if (names.length > 0) this.problems.push({ kind: 'secret-in-host', names });
    else if (!HOST_VALUE.test(text) || (text.includes(':') && !this.head.includes('://'))) {
      this.problems.push({ kind: 'invalid-host-value', names: variable ? [variable] : [] });
    } else this.extendHead(this.head + text);
  }

  private extendHead(head: string): void {
    if (head.length > MAX_HEAD_LENGTH) {
      if (!this.problems.some(problem => problem.kind === 'invalid-url')) {
        this.problems.push({ kind: 'invalid-url' });
      }
      return;
    }
    this.head = head;
  }

  private addValue(value: MarkedText): void {
    const text = encodeMarked(value, encodeUrlValue);
    if (this.place === 'path') this.path.push({ text, isValue: true });
    else if (this.place === 'query') this.query.push(text);
  }

  /** `..` survives encoding, and would let a value climb out of the folder the URL names. */
  private hasDotSegmentFromValue(): boolean {
    let segment = '';
    let holdsValue = false;
    const isBad = (): boolean => holdsValue && DOT_SEGMENT.test(segment);
    for (const { text, isValue } of this.path) {
      if (isValue) {
        segment += text.text;
        holdsValue ||= text.text !== '';
        continue;
      }
      const [first, ...others] = text.text.split('/');
      segment += first;
      for (const next of others) {
        if (isBad()) return true;
        segment = next;
        holdsValue = false;
      }
    }
    return isBad();
  }
}

const failed = (problem: FillProblem): { ok: false; problems: FillProblem[] } => ({
  ok: false,
  problems: [problem]
});

/** The origin a scheme and authority stand for. */
function parseHead(head: string): Filled<string> {
  if (!/^https?:/i.test(head)) return failed({ kind: 'unsupported-scheme' });
  if (head.includes('@')) return failed({ kind: 'credentials-in-url' });
  // With its slash: a parser trims spaces from the end of its input, but refuses them in the URL this becomes.
  const url = `${head}/`;
  return URL.canParse(url)
    ? { ok: true, value: new URL(url).origin }
    : failed({ kind: 'invalid-url' });
}

/** The URL as a parser rewrites it. Where that moves the text (`/a/../b`), everything after the origin is marked. */
function asParsed(url: MarkedText, origin: string): MarkedText {
  const { href } = new URL(url.text);
  if (href === url.text) return url;
  const names = secretNamesIn(url);
  return names.length === 0
    ? plainText(href)
    : withSpans(href, [{ start: origin.length, end: href.length, names }]);
}

/** Looks at all of the URL, since its scheme can come from several variables. */
function missingScheme(parts: readonly FilledPart[]): '' | typeof DEFAULT_SCHEME {
  const text = parts.flatMap(part => part.map(({ content }) => content.text)).join('');
  return SCHEME.test(text.replace(LEFT_OUT, '')) ? '' : DEFAULT_SCHEME;
}

/** Fills in a request's URL and its enabled parameters. One without a scheme, such as `localhost:3000/x`, is `http`. */
export function fillUrl(
  template: string,
  params: readonly HttpField[],
  scope: VariableScope,
  { isSocket = false }: { isSocket?: boolean } = {}
): Filled<FilledUrl> {
  const problems: FillProblem[] = [];
  const parts = fillParts(template.trim(), scope);
  const builder = new UrlBuilder(parts.ok ? missingScheme(parts.value) : '');
  if (parts.ok) for (const part of parts.value) builder.add(part);
  else problems.push(...parts.problems);

  for (const param of params) {
    if (param.enabled === false || (param.name === '' && param.value === '')) continue;
    const name = fillText(param.name, scope);
    const value = fillText(param.value, scope);
    if (name.ok && value.ok) builder.addParameter(name.value, value.value);
    for (const filled of [name, value]) {
      if (filled.ok) continue;
      problems.push(...filled.problems.map(problem => ({ ...problem, fieldId: param.id })));
    }
  }
  return problems.length > 0 ? { ok: false, problems } : builder.build(isSocket);
}
