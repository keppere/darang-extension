import { formatJson } from './formatJson';
import { walkJson } from './jsonWalk';

/** Every value looked at counts, so that `$..*..*..*` ends. */
const MAX_VISITS = 3_000_000;
const MAX_RESULT_CHARS = 20_000_000;
const MAX_PATH_LENGTH = 1000;

/** A value by where it is written. */
export interface JsonNode {
  start: number;
  end: number;
  /** Where each key is written, for an object. */
  keys?: [start: number, end: number][];
  /** For an object or an array. */
  children?: JsonNode[];
  /** Several texts, one after another: no value of its own. */
  isSequence?: true;
}

type Scalar = string | number | boolean | null;
type Comparison = '==' | '!=' | '<=' | '>=' | '<' | '>';

type Selector =
  | { kind: 'name'; name: string }
  | { kind: 'index'; index: number }
  | { kind: 'slice'; from?: number; to?: number; step: number }
  | { kind: 'all' }
  | { kind: 'where'; path: Step[]; comparison?: { operator: Comparison; value: Scalar } };

interface Step {
  /** Every value below counts too, not only those right below. */
  isDeep: boolean;
  selectors: Selector[];
}

/** What is wrong with a filter, in words for the user. */
export class JsonPathError extends Error {}

const NAME = /[\p{L}\p{N}_$-]+/uy;
const INTEGER = /-?\d{1,15}/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /(?:true|false|null)\b/y;
const UNICODE_ESCAPE = /u([\da-fA-F]{4})/y;
const ESCAPES: Readonly<Record<string, string>> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t'
};
const COMPARISON = /==|!=|<=|>=|<|>/y;

class PathParser {
  private position = 0;

  constructor(private readonly text: string) {}

  parse(): Step[] {
    this.skipSpaces();
    this.take('$');
    const steps = this.steps();
    this.skipSpaces();
    if (this.position < this.text.length) this.fail();
    return steps;
  }

  private fail(): never {
    const rest = this.text.slice(this.position, this.position + 20);
    throw new JsonPathError(
      rest === '' ? 'The filter ends too early.' : `The filter cannot be read at "${rest}".`
    );
  }

  private take(token: string): boolean {
    if (!this.text.startsWith(token, this.position)) return false;
    this.position += token.length;
    return true;
  }

  private match(expression: RegExp): string | undefined {
    expression.lastIndex = this.position;
    const found = expression.exec(this.text)?.[0];
    if (found !== undefined) this.position += found.length;
    return found;
  }

  private skipSpaces(): void {
    while (this.text[this.position] === ' ') this.position++;
  }

  private steps(): Step[] {
    const steps: Step[] = [];
    for (;;) {
      const isFirst = this.position === 0;
      const isDeep = this.take('..');
      if (this.take('[')) steps.push({ isDeep, selectors: this.bracket() });
      // `users[0]` is as good as `$.users[0]`.
      else if (isDeep || this.take('.') || (isFirst && this.text !== '')) {
        if (this.take('*')) steps.push({ isDeep, selectors: [{ kind: 'all' }] });
        else {
          const name = this.match(NAME);
          if (name === undefined) this.fail();
          steps.push({ isDeep, selectors: [{ kind: 'name', name }] });
        }
      } else return steps;
    }
  }

  private bracket(): Selector[] {
    const selectors: Selector[] = [];
    do {
      this.skipSpaces();
      selectors.push(this.selector());
      this.skipSpaces();
    } while (this.take(','));
    if (!this.take(']')) this.fail();
    return selectors;
  }

  private selector(): Selector {
    if (this.take('*')) return { kind: 'all' };
    if (this.take('?')) return this.where();
    const name = this.quoted();
    if (name !== undefined) return { kind: 'name', name };
    const from = this.integer();
    if (!this.take(':')) {
      if (from === undefined) this.fail();
      return { kind: 'index', index: from };
    }
    const to = this.integer();
    const step = this.take(':') ? (this.integer() ?? 1) : 1;
    if (step === 0) throw new JsonPathError('A step of 0 leads nowhere. Use 1 or more.');
    return { kind: 'slice', from, to, step };
  }

  private integer(): number | undefined {
    const found = this.match(INTEGER);
    return found === undefined ? undefined : Number(found);
  }

  private quoted(): string | undefined {
    const quote = this.text[this.position];
    if (quote !== '"' && quote !== "'") return undefined;
    let value = '';
    for (let at = this.position + 1; at < this.text.length; at++) {
      const character = this.text[at];
      if (character === quote) {
        this.position = at + 1;
        return value;
      }
      if (character !== '\\') {
        value += character;
        continue;
      }
      at++;
      UNICODE_ESCAPE.lastIndex = at;
      const code = UNICODE_ESCAPE.exec(this.text)?.[1];
      if (code !== undefined) {
        value += String.fromCharCode(parseInt(code, 16));
        at += code.length;
      } else {
        const escaped = this.text[at] ?? '';
        value += ESCAPES[escaped] ?? escaped;
      }
    }
    throw new JsonPathError('A quote in the filter is not closed.');
  }

  private where(): Selector {
    this.skipSpaces();
    const isWrapped = this.take('(');
    this.skipSpaces();
    if (!this.take('@')) this.fail();
    const path = this.steps();
    this.skipSpaces();
    const operator = this.match(COMPARISON) as Comparison | undefined;
    let comparison: { operator: Comparison; value: Scalar } | undefined;
    if (operator) {
      this.skipSpaces();
      comparison = { operator, value: this.scalar() };
      this.skipSpaces();
    }
    if (isWrapped && !this.take(')')) this.fail();
    return { kind: 'where', path, comparison };
  }

  private scalar(): Scalar {
    const text = this.quoted();
    if (text !== undefined) return text;
    const word = this.match(WORD) ?? this.match(NUMBER);
    if (word === undefined) this.fail();
    return JSON.parse(word) as Scalar;
  }
}

export function readTree(text: string): JsonNode {
  const roots: JsonNode[] = [];
  const open: JsonNode[] = [];
  const add = (node: JsonNode): void => {
    (open.at(-1)?.children ?? roots).push(node);
  };
  const end = walkJson(text, {
    open(kind, start) {
      const node: JsonNode = { start, end: start, children: [] };
      if (kind === 'object') node.keys = [];
      add(node);
      open.push(node);
    },
    close(stop) {
      const node = open.pop();
      if (node) node.end = stop;
    },
    key: (start, stop) => void open.at(-1)?.keys?.push([start, stop]),
    scalar: (start, stop) => add({ start, end: stop })
  });
  if (end !== 'complete' || roots.length === 0) {
    throw new JsonPathError('This reply is not complete JSON, so it cannot be filtered.');
  }
  // One text per line is searched like a list of them.
  return roots.length === 1
    ? roots[0]
    : { start: 0, end: text.length, children: roots, isSequence: true };
}

class Evaluation {
  private visits = 0;

  constructor(private readonly text: string) {}

  run(root: JsonNode, steps: readonly Step[]): JsonNode[] {
    let nodes = [root];
    for (const { isDeep, selectors } of steps) {
      const next: JsonNode[] = [];
      for (const node of nodes) {
        for (const from of isDeep ? this.withDescendants(node) : [node]) {
          for (const selector of selectors) this.select(from, selector, next);
        }
      }
      nodes = next;
    }
    return nodes;
  }

  visit(count = 1): void {
    this.visits += count;
    if (this.visits > MAX_VISITS) {
      throw new JsonPathError('This filter looks at too many values. Make it more specific.');
    }
  }

  /** In the order they are written. */
  private *withDescendants(root: JsonNode): Generator<JsonNode> {
    const pending = [root];
    for (let node = pending.pop(); node; node = pending.pop()) {
      yield node;
      const { children = [] } = node;
      for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
    }
  }

  private select(node: JsonNode, selector: Selector, found: JsonNode[]): void {
    // Also where there is nothing to select: a path can ask for that millions of times.
    this.visit();
    const { children, keys } = node;
    if (!children) return;
    switch (selector.kind) {
      case 'name':
        this.visit(keys?.length ?? 0);
        keys?.forEach(([start, end], index) => {
          if (this.textAt(start, end) === selector.name) found.push(children[index]);
        });
        return;
      case 'index': {
        const { index } = selector;
        const child = keys ? undefined : children.at(index);
        if (child) found.push(child);
        return;
      }
      case 'slice':
        if (!keys) this.slice(children, selector, found);
        return;
      case 'all':
        this.visit(children.length);
        for (const child of children) found.push(child);
        return;
      case 'where':
        for (const child of children) {
          this.visit();
          if (this.holds(child, selector)) found.push(child);
        }
        return;
      default:
        selector satisfies never;
    }
  }

  private slice(
    children: readonly JsonNode[],
    { from, to, step }: Extract<Selector, { kind: 'slice' }>,
    found: JsonNode[]
  ): void {
    const { length } = children;
    this.visit(length);
    const at = (index: number): number => (index < 0 ? index + length : index);
    if (step > 0) {
      const end = Math.min(length, at(to ?? length));
      for (let index = Math.max(0, at(from ?? 0)); index < end; index += step) {
        found.push(children[index]);
      }
    } else {
      const end = to === undefined ? -1 : Math.max(-1, at(to));
      for (let index = Math.min(length - 1, at(from ?? length - 1)); index > end; index += step) {
        found.push(children[index]);
      }
    }
  }

  private holds(
    node: JsonNode,
    { path, comparison }: Extract<Selector, { kind: 'where' }>
  ): boolean {
    const found = this.run(node, path);
    if (!comparison) return found.length > 0;
    const { operator, value } = comparison;
    if (operator === '!=') return !found.some(candidate => this.valueOf(candidate) === value);
    return found.some(candidate => {
      const own = this.valueOf(candidate);
      if (operator === '==') return own === value;
      const areNumbers = typeof own === 'number' && typeof value === 'number';
      const areTexts = typeof own === 'string' && typeof value === 'string';
      if (!areNumbers && !areTexts) return false;
      if (operator === '<') return own < value;
      if (operator === '<=') return own <= value;
      return operator === '>' ? own > value : own >= value;
    });
  }

  /** `undefined` for an object or an array, which equals nothing. */
  private valueOf({ start, end, children }: JsonNode): Scalar | undefined {
    return children ? undefined : this.scalarAt(start, end);
  }

  textAt(start: number, end: number): string {
    // Most keys have nothing to undo.
    const inner = this.text.slice(start + 1, end - 1);
    return inner.includes('\\') ? String(this.scalarAt(start, end)) : inner;
  }

  private scalarAt(start: number, end: number): Scalar {
    const written = this.text.slice(start, end);
    try {
      return JSON.parse(written) as Scalar;
    } catch {
      // A masked secret, or a string with a character JSON does not allow: compared as it is written.
      return written;
    }
  }
}

export interface JsonPathResult {
  /** The found values as one formatted list. */
  text: string;
  count: number;
}

/** The values a path leads to. Throws a `JsonPathError` for a path that cannot be used. */
export function filterJson(text: string, path: string): JsonPathResult {
  if (path.length > MAX_PATH_LENGTH) throw new JsonPathError('The filter is too long.');
  const steps = new PathParser(path.trim()).parse();
  const found = new Evaluation(text)
    .run(readTree(text), steps)
    .flatMap(node => (node.isSequence && node.children) || [node]);
  let length = 0;
  for (const { start, end } of found) length += end - start + 1;
  const tooMuch = 'The filter finds too much to show. Make it more specific.';
  if (length > MAX_RESULT_CHARS) throw new JsonPathError(tooMuch);
  const list = `[${found.map(({ start, end }) => text.slice(start, end)).join(',')}]`;
  const formatted = formatJson(list);
  if (formatted === undefined) throw new JsonPathError(tooMuch);
  return { text: formatted, count: found.length };
}

export type JsonType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

const typeOf = (text: string, { start, children, keys }: JsonNode): JsonType => {
  if (children) return keys ? 'object' : 'array';
  const first = text[start];
  if (first === '"') return 'string';
  if (first === 't' || first === 'f') return 'boolean';
  return first === 'n' ? 'null' : 'number';
};

/** A value of a JSON text. */
export interface JsonValue {
  type: JsonType;
  /** As it is written: a number with all its digits, a string in its quotes. */
  written: string;
  /** What a string says, and any other single value as it is written. Not for an object or a list. */
  text?: string;
  /** What a list holds. */
  items?: Iterable<JsonValue> & { count: number };
}

/** Looks up paths in one text, which is read once. All of them together look at a limited number of values. */
export class JsonQuery {
  private readonly root: JsonNode;
  private readonly evaluation: Evaluation;

  /** Throws a `JsonPathError` for a text that is not JSON. */
  constructor(private readonly text: string) {
    this.root = readTree(text);
    this.evaluation = new Evaluation(text);
  }

  /** Every value a path leads to. Throws a `JsonPathError` for a path that cannot be used. */
  find(path: string): JsonValue[] {
    if (path.length > MAX_PATH_LENGTH) throw new JsonPathError('The filter is too long.');
    const steps = new PathParser(path.trim()).parse();
    return this.evaluation
      .run(this.root, steps)
      .flatMap(node => (node.isSequence && node.children) || [node])
      .map(node => this.valueOf(node));
  }

  private valueOf(node: JsonNode): JsonValue {
    const { text, evaluation } = this;
    const type = typeOf(text, node);
    const written = text.slice(node.start, node.end);
    if (type === 'string') return { type, written, text: evaluation.textAt(node.start, node.end) };
    if (type !== 'array' && type !== 'object') return { type, written, text: written };
    if (type === 'object') return { type, written };
    const { children = [] } = node;
    const valueOf = (child: JsonNode): JsonValue => this.valueOf(child);
    return {
      type,
      written,
      items: {
        count: children.length,
        *[Symbol.iterator]() {
          for (const child of children) {
            evaluation.visit();
            yield valueOf(child);
          }
        }
      }
    };
  }
}
