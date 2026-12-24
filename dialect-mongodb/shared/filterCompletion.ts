// ──────────────────────────────────────────────
// filterCompletion.ts: what can come next at a place in the text of a filter, sort or projection. The text is
// unfinished while it is typed, so it is only scanned up to the cursor for the brackets that are open and the keys they
// belong to, never parsed.
// ──────────────────────────────────────────────

import { shellKey } from './mongoShellText';
import type { QueryPath } from './schemaFields';

export type CompletedText = 'filter' | 'fields';

export interface CompletionItem {
  readonly label: string;
  /** The types of a field, or what an operator does. */
  readonly detail: string;
  readonly kind: 'field' | 'operator';
  readonly insert: string;
  /** Where the cursor goes, from the start of `insert`. */
  readonly cursorAt: number;
}

export interface Completion {
  /** The part of the text that an item takes the place of. */
  readonly from: number;
  readonly to: number;
  readonly items: readonly CompletionItem[];
}

const MAX_ITEMS = 50;

const LOGICAL: readonly (readonly [name: string, detail: string])[] = [
  ['$and', 'all of these filters match'],
  ['$or', 'one of these filters matches'],
  ['$nor', 'none of these filters matches'],
  ['$expr', 'an aggregation expression is true']
];

/** The operator, what it does, and what its value starts as; `|` is where the cursor goes. */
const OPERATORS: readonly (readonly [name: string, detail: string, value: string])[] = [
  ['$eq', 'equal to', '|'],
  ['$ne', 'not equal to', '|'],
  ['$gt', 'greater than', '|'],
  ['$gte', 'greater than or equal to', '|'],
  ['$lt', 'less than', '|'],
  ['$lte', 'less than or equal to', '|'],
  ['$in', 'one of these values', '[|]'],
  ['$nin', 'none of these values', '[|]'],
  ['$exists', 'the field is there', 'true|'],
  ['$type', 'of this type', '"|"'],
  ['$regex', 'matches a regular expression', '"|"'],
  ['$not', 'does not match these operators', '{ | }'],
  ['$all', 'an array with all these values', '[|]'],
  ['$elemMatch', 'one item of the array matches', '{ | }'],
  ['$size', 'an array of this length', '|'],
  ['$mod', 'divided by, with this remainder', '[|]']
];

/** An open bracket, and what is known of where the cursor is inside it. */
export interface Frame {
  readonly bracket: '{' | '[' | '(';
  /** The key whose value this bracket opens; undefined at the start and inside arrays. */
  readonly under?: string;
  /** The last key of an object, once its colon was read. */
  key?: string;
  expects: 'key' | 'colon' | 'value';
}

/** What is being typed at the cursor: a bare word, or the inside of a string that is still open. */
export interface Word {
  readonly from: number;
  readonly text: string;
  readonly quote?: string;
}

interface Place {
  readonly frames: readonly Frame[];
  readonly word: Word;
}

const WORD_RE = /[\p{L}\p{N}_$.]/u;

/** Undefined where nothing can be offered: inside a comment, or after text that is no filter. */
export function placeAt(text: string, cursor: number): Place | undefined {
  const frames: Frame[] = [];
  let at = 0;
  let lastWord = '';
  while (at < cursor) {
    const char = text[at];
    const top = frames.at(-1);
    if (char === '"' || char === "'") {
      const end = stringEnd(text, at, cursor);
      if (end === undefined) {
        return { frames, word: { from: at, text: text.slice(at + 1, cursor), quote: char } };
      }
      lastWord = text.slice(at + 1, end - 1);
      if (top?.expects === 'key') top.expects = 'colon';
      at = end;
    } else if (text.startsWith('//', at) || text.startsWith('/*', at)) {
      const isLine = text[at + 1] === '/';
      const end = text.indexOf(isLine ? '\n' : '*/', at + 2);
      if (end === -1 || end >= cursor) return undefined;
      at = end + (isLine ? 1 : 2);
    } else if (char === '/' && top?.expects === 'value') {
      const end = stringEnd(text, at, cursor);
      if (end === undefined) return undefined;
      at = end;
    } else if (WORD_RE.test(char)) {
      let end = at;
      while (end < cursor && WORD_RE.test(text[end])) end++;
      if (end === cursor) return { frames, word: { from: at, text: text.slice(at, cursor) } };
      lastWord = text.slice(at, end);
      if (top?.expects === 'key') top.expects = 'colon';
      at = end;
    } else {
      readMark(frames, char, lastWord);
      at++;
    }
  }
  return { frames, word: { from: cursor, text: '' } };
}

function readMark(frames: Frame[], char: string, lastWord: string): void {
  const top = frames.at(-1);
  if (char === '{' || char === '[' || char === '(') {
    const under = top?.bracket === '{' ? top.key : undefined;
    frames.push({ bracket: char, under, expects: char === '{' ? 'key' : 'value' });
  } else if (char === '}' || char === ']' || char === ')') {
    frames.pop();
  } else if (top?.bracket === '{' && char === ':') {
    top.key = lastWord;
    top.expects = 'value';
  } else if (top?.bracket === '{' && char === ',') {
    top.key = undefined;
    top.expects = 'key';
  }
}

/** Just after the closing quote or slash; undefined when it is not closed before the cursor. */
function stringEnd(text: string, start: number, cursor: number): number | undefined {
  for (let at = start + 1; at < cursor; at++) {
    if (text[at] === '\\') at++;
    else if (text[at] === text[start]) return at + 1;
  }
  return undefined;
}

/** What the keys of the innermost object are. `prefix` is the path of the array whose items `$elemMatch` tests. */
type KeyRole =
  | { readonly kind: 'fields'; readonly prefix: string; readonly isWholeFilter: boolean }
  | { readonly kind: 'operators'; readonly path: string };

const FILTER_LISTS: ReadonlySet<string> = new Set(['$and', '$or', '$nor']);

/** Follows the open brackets from the outside in. Undefined inside a value or an operator that takes no field. */
function keyRole(frames: readonly Frame[]): KeyRole | undefined {
  let role: KeyRole | undefined;
  for (const [depth, { bracket, under }] of frames.entries()) {
    if (bracket === '(') return undefined;
    if (depth === 0) {
      if (bracket !== '{') return undefined;
      role = { kind: 'fields', prefix: '', isWholeFilter: true };
    } else if (bracket === '[') {
      // The items of `$and: [` are filters like the one around it.
      if (role?.kind !== 'fields' || !under || !FILTER_LISTS.has(under)) return undefined;
    } else if (under === undefined) {
      if (frames[depth - 1].bracket !== '[') return undefined;
    } else if (role?.kind === 'fields') {
      if (under.startsWith('$')) return undefined;
      role = { kind: 'operators', path: role.prefix + under };
    } else if (under === '$elemMatch' && role) {
      role = { kind: 'fields', prefix: `${role.path}.`, isWholeFilter: false };
    } else if (under !== '$not') {
      return undefined;
    }
  }
  return role;
}

/** Fields that start with what is typed come first, then those that have it somewhere. */
function ranked(paths: readonly QueryPath[], typed: string): QueryPath[] {
  const wanted = typed.toLowerCase();
  const starts = paths.filter(({ path }) => path.toLowerCase().startsWith(wanted));
  const contains = paths.filter(({ path }) => path.toLowerCase().indexOf(wanted) > 0);
  return [...starts, ...contains];
}

export function completeQueryText(
  text: string,
  cursor: number,
  paths: readonly QueryPath[],
  completed: CompletedText
): Completion | undefined {
  const place = placeAt(text, cursor);
  const top = place?.frames.at(-1);
  if (!place || top?.bracket !== '{') return undefined;
  const { frames, word } = place;
  const role = keyRole(frames);
  if (!role) return undefined;
  if (completed === 'fields' && frames.length > 1) return undefined;

  let items: CompletionItem[] = [];
  if (top.expects === 'key') {
    items = role.kind === 'fields' ? fieldItems(text, cursor, word, role, paths) : [];
    if (completed === 'filter') items.push(...operatorItems(word, role));
  } else if (top.expects === 'value' && role.kind === 'fields' && completed === 'filter') {
    // After `status: `, an operator brings the object it needs.
    const isOnField = top.key !== undefined && !top.key.startsWith('$');
    if (isOnField && !word.quote && isBareStart(word.text)) items = wrappedOperators(word.text);
  }
  if (items.length === 0) return undefined;
  return { from: word.from, to: closedEnd(text, cursor, word), items: items.slice(0, MAX_ITEMS) };
}

/** A value that starts with anything but a dollar is a literal the user is writing. */
function isBareStart(typed: string): boolean {
  return typed === '' || typed.startsWith('$');
}

/** An open quote that an editor or the user already closed goes with it. */
export function closedEnd(text: string, cursor: number, { quote }: Word): number {
  return quote && text[cursor] === quote ? cursor + 1 : cursor;
}

function fieldItems(
  text: string,
  cursor: number,
  word: Word,
  { prefix }: Extract<KeyRole, { kind: 'fields' }>,
  paths: readonly QueryPath[]
): CompletionItem[] {
  if (word.text.startsWith('$')) return [];
  const within = paths
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, types }) => ({ path: path.slice(prefix.length), types }));
  const hasColon = /^\s*:/.test(text.slice(closedEnd(text, cursor, word)));
  return ranked(within, word.text).map(({ path, types }) => {
    const key = word.quote ? word.quote + path + word.quote : shellKey(path);
    // A quoted name must be quoted the way its own characters allow.
    const safeKey = /["'\\]/.test(path) ? JSON.stringify(path) : key;
    const insert = hasColon ? safeKey : `${safeKey}: `;
    return { label: path, detail: types, kind: 'field', insert, cursorAt: insert.length };
  });
}

function operatorItems(word: Word, role: KeyRole): CompletionItem[] {
  if (word.quote) return [];
  if (role.kind === 'operators') return operatorsLike(word.text, text => text);
  if (!role.isWholeFilter) return operatorsLike(word.text, text => text);
  if (!word.text.startsWith('$') && word.text !== '') return [];
  return LOGICAL.filter(([name]) => name.startsWith(word.text)).map(([name, detail]) => {
    const [open, close] = name === '$expr' ? ['{ ', ' }'] : ['[{ ', ' }]'];
    const before = `${name}: ${open}`;
    return {
      label: name,
      detail,
      kind: 'operator',
      insert: before + close,
      cursorAt: before.length
    };
  });
}

const wrappedOperators = (typed: string) => operatorsLike(typed, text => `{ ${text} }`);

function operatorsLike(typed: string, wrap: (text: string) => string): CompletionItem[] {
  const wanted = typed.replace(/^\$/, '');
  return OPERATORS.filter(([name]) => name.slice(1).startsWith(wanted)).map(
    ([name, detail, value]) => {
      const marked = wrap(`${name}: ${value}`);
      return {
        label: name,
        detail,
        kind: 'operator',
        insert: marked.replace('|', ''),
        cursorAt: marked.indexOf('|')
      };
    }
  );
}
