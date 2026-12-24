// ──────────────────────────────────────────────
// completionContext.ts: what can stand at the cursor, from the text before it.
// ──────────────────────────────────────────────

import { tokenizer, tokTypes, type Token } from 'acorn';
import { ACORN_OPTIONS } from './parseMongoScript';
import { tokenValue } from './tokenValue';

/** The word at the cursor is not part of the answer: it is what the suggestions are filtered by. */
export type CompletionPlace =
  /** Nothing of a statement yet. */
  | { readonly kind: 'start' }
  /** After `db.` */
  | { readonly kind: 'database' }
  /** After `db.orders.` */
  | { readonly kind: 'collection'; readonly collection: string }
  /** After `db.orders.find(…).` */
  | { readonly kind: 'cursor'; readonly method: string }
  /** Where the name of a field, operator or option stands. */
  | (InCall & { readonly kind: 'key'; readonly path: readonly string[] })
  /** Where a value stands. */
  | (InCall & { readonly kind: 'value'; readonly path: readonly string[] });

interface InCall {
  readonly collection?: string;
  /** The method whose argument this is, and which argument, from 0. */
  readonly method: string;
  readonly argument: number;
}

interface Frame {
  readonly open: '(' | '[' | '{';
  /** `(`: the called method. */
  readonly method?: string;
  argument: number;
  /** `{`: the field whose value comes next, while one does. */
  field?: string;
}

/** The names a chain has so far, up to its first call: `db.shop.orders.find` → shop.orders, find. */
interface Chain {
  names: string[];
  collection?: string;
  method?: string;
}

/** A field path that is being written: its quote is open. */
const OPEN_PATH_RE = /["']\$[\w$.]*$/;

export function openFieldPath(textBefore: string): string | undefined {
  return OPEN_PATH_RE.exec(textBefore)?.[0];
}

export function completionPlace(textBefore: string): CompletionPlace | undefined {
  const word = openFieldPath(textBefore) ?? /[$\w]*$/.exec(textBefore)?.[0] ?? '';
  const tokens = readTokens(textBefore.slice(0, textBefore.length - word.length));
  if (!tokens) return undefined;
  const frames: Frame[] = [];
  let chain: Chain = { names: [] };
  let isAfterDot = false;
  for (const [at, token] of tokens.entries()) {
    const { label } = token.type;
    const top = frames.at(-1);
    if (!top && startsStatement(tokens, at)) chain = { names: [] };
    if (label === '(' || label === '[' || label === '{') {
      frames.push({ open: label, argument: 0, ...(label === '(' ? called(chain, top) : {}) });
    } else if (label === ')' || label === ']' || label === '}') {
      const closed = frames.pop();
      if (closed?.open === '[' && frames.length === 0) addQuoted(chain, tokens[at - 1]);
      if (closed?.open === '(' && frames.length === 0) addCollectionCall(chain, tokens[at - 1]);
    } else if (label === ',') {
      if (top) {
        top.argument++;
        top.field = undefined;
      }
    } else if (label === ':') {
      if (top) top.field = wordOf(tokens[at - 1]);
    } else if (!top && wordOf(token) !== undefined && label !== 'string') {
      chain.names.push(wordOf(token) ?? '');
    }
    isAfterDot = label === '.';
  }
  return frames.length > 0 ? insideCall(chain, frames) : inChain(chain, isAfterDot);
}

function readTokens(text: string): Token[] | undefined {
  let isInComment = false;
  const onComment = (isBlock: boolean, _text: string, _start: number, end: number) => {
    isInComment = !isBlock && end === text.length;
  };
  try {
    const tokens = [...tokenizer(text, { ...ACORN_OPTIONS, onComment })];
    return isInComment ? undefined : tokens;
  } catch {
    // Inside a string or a block comment.
    return undefined;
  }
}

function startsStatement(tokens: readonly Token[], at: number): boolean {
  const before = tokens[at - 1];
  return (
    before?.type === tokTypes.semi ||
    (tokenValue(tokens[at]) === 'db' && before !== undefined && before.type !== tokTypes.dot)
  );
}

function wordOf(token: Token | undefined): string | undefined {
  if (!token) return undefined;
  if (token.type === tokTypes.name || token.type === tokTypes.string)
    return String(tokenValue(token));
  return token.type.keyword;
}

/** The method a bracket at the end of the chain calls. Deeper ones belong to constructors such as `ObjectId(`. */
function called(chain: Chain, outer: Frame | undefined): Pick<Frame, 'method'> {
  if (outer) return {};
  const [root, ...names] = chain.names;
  if (root !== 'db') return {};
  const method = names.pop();
  if (method !== 'getCollection' && chain.method === undefined) {
    if (names.length > 0) chain.collection ??= names.join('.');
    chain.method = method;
  }
  chain.names = ['db'];
  return { method };
}

/** `db["orders"]` */
function addQuoted(chain: Chain, name: Token | undefined): void {
  if (chain.collection === undefined && name?.type === tokTypes.string) {
    chain.collection = String(tokenValue(name));
  }
}

/** `db.getCollection("orders")` */
function addCollectionCall(chain: Chain, name: Token | undefined): void {
  if (chain.method === undefined) addQuoted(chain, name);
}

function inChain(chain: Chain, isAfterDot: boolean): CompletionPlace | undefined {
  if (!isAfterDot) return chain.names.length === 0 ? { kind: 'start' } : undefined;
  if (chain.names[0] !== 'db') return undefined;
  if (chain.method !== undefined) return { kind: 'cursor', method: chain.method };
  const collection = chain.collection ?? chain.names.slice(1).join('.');
  return collection ? { kind: 'collection', collection } : { kind: 'database' };
}

function insideCall(chain: Chain, frames: readonly Frame[]): CompletionPlace | undefined {
  const [call, ...inner] = frames;
  if (call.open !== '(' || call.method === undefined) return undefined;
  // A bracket of a constructor: only what it documents fits there.
  if (inner.some(frame => frame.open === '(')) return undefined;
  const top = inner.at(-1);
  const isKey = top?.open === '{' && top.field === undefined;
  const path = inner.flatMap(frame => (frame.field === undefined ? [] : [frame.field]));
  return {
    kind: isKey ? 'key' : 'value',
    ...(chain.collection === undefined ? {} : { collection: chain.collection }),
    method: call.method,
    argument: call.argument,
    path
  };
}
