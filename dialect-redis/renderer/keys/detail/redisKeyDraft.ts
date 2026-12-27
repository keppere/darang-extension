// ──────────────────────────────────────────────
// What was typed in a key's detail and is not saved. A draft holds only the changes, each with what the server had when
// it was made, so that a save can tell whether the key changed since.
// ──────────────────────────────────────────────

import {
  REDIS_EDIT_MAX_ITEMS,
  isRedisScore,
  type RedisSaveKeyRequest,
  type RedisValueEdit
} from '@ext/dialect-redis/shared/redisEdits';
import { REDIS_PREVIEW_CHARS } from '@ext/dialect-redis/shared/redisKeyDetails';
import { compactJsonText, prettyJsonText } from '@ext/dialect-redis/shared/redisJsonText';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';
import { textToBase64, typedToBase64 } from '../redisEditBytes';
import { expiryText, parseExpiry } from '../redisExpiry';
import { ENTRY_KINDS, isEntriesType, parseStreamEntry, type RedisEntry } from './redisEntries';

/** The value of a string, or a JSON document's value at a path, as the editor shows it. */
export interface LoadedText {
  readonly value: RedisBytes;
  /** Shown with a line for each JSON value; it goes back on one line where it was on one. */
  readonly isPretty: boolean;
  /** For a JSON document: the path, and what `JSON.GET` answered for it. */
  readonly json?: { readonly path: string; readonly expected: string };
}

export interface TextChange extends LoadedText {
  readonly typed: string;
}

export interface EntryChange {
  readonly entry: RedisEntry;
  /** What was typed, by column; undefined where nothing changed. */
  readonly typed: readonly (string | undefined)[];
  readonly isDeleted: boolean;
}

export interface NewEntry {
  readonly id: string;
  readonly typed: readonly string[];
}

export interface RedisKeyDraft {
  readonly type: string;
  readonly name?: string;
  /** What was typed for the expiry, and what it was. */
  readonly expiry?: string;
  readonly text?: TextChange;
  readonly changed: Readonly<Record<string, EntryChange>>;
  readonly added: readonly NewEntry[];
}

export function emptyDraft(type: string): RedisKeyDraft {
  return { type, changed: {}, added: [] };
}

export function isEmptyDraft(draft: RedisKeyDraft): boolean {
  return (
    draft.name === undefined &&
    draft.expiry === undefined &&
    draft.text === undefined &&
    draft.added.length === 0 &&
    Object.keys(draft.changed).length === 0
  );
}

// ── Changes ───────────────────────────────────

/** What was typed over a text, or undefined when it still says the same: an escape can be written in two ways. */
function changedText(typed: string, loaded: RedisBytes): string | undefined {
  return typedToBase64(typed, loaded) === loaded.bytes ? undefined : typed;
}

export function withName(draft: RedisKeyDraft, key: RedisBytes, name: string): RedisKeyDraft {
  return { ...draft, name: changedText(name, key) };
}

export function withExpiry(draft: RedisKeyDraft, ttlMs: string, typed: string): RedisKeyDraft {
  return { ...draft, expiry: typed.trim() === expiryText(ttlMs) ? undefined : typed };
}

export function shownText({ value, isPretty }: LoadedText): string {
  return (isPretty && prettyJsonText(value.display)) || value.display;
}

/** The editor has one kind of line end, and gives a value with several back with its own. */
const lines = (text: string) => text.replace(/\r\n?/g, '\n');

/**
 * `loaded` is what the editor shows when nothing was typed yet. A change that is there keeps what it was made to: the
 * value may have been read again since, or at another JSON path.
 */
export function withText(draft: RedisKeyDraft, loaded: LoadedText, typed: string): RedisKeyDraft {
  const base = draft.text ?? loaded;
  const isUnchanged = lines(typed) === lines(shownText(base));
  return { ...draft, text: isUnchanged ? undefined : { ...base, typed } };
}

/** The same change in the other view of the JSON. Text that is no JSON yet stays as it is. */
export function withPretty(draft: RedisKeyDraft, isPretty: boolean): RedisKeyDraft {
  const { text } = draft;
  if (!text || text.isPretty === isPretty) return draft;
  const typed = (isPretty ? prettyJsonText(text.typed) : compactJsonText(text.typed)) ?? text.typed;
  return { ...draft, text: { ...text, isPretty, typed } };
}

function withChange(draft: RedisKeyDraft, change: EntryChange): RedisKeyDraft {
  const { [change.entry.id]: _, ...others } = draft.changed;
  const isUnchanged = !change.isDeleted && change.typed.every(cell => cell === undefined);
  return { ...draft, changed: isUnchanged ? others : { ...others, [change.entry.id]: change } };
}

function changeOf(draft: RedisKeyDraft, entry: RedisEntry): EntryChange {
  return (
    draft.changed[entry.id] ?? {
      entry,
      typed: entry.cells.map(() => undefined),
      isDeleted: false
    }
  );
}

export function withCell(
  draft: RedisKeyDraft,
  entry: RedisEntry,
  column: number,
  typed: string
): RedisKeyDraft {
  const change = changeOf(draft, entry);
  // Compared with the entry the change was made to: the one that is loaded now may be newer.
  const next = changedText(typed, change.entry.cells[column]);
  return withChange(draft, {
    ...change,
    typed: change.typed.map((cell, i) => (i === column ? next : cell))
  });
}

export function withDeleted(
  draft: RedisKeyDraft,
  entry: RedisEntry,
  isDeleted: boolean
): RedisKeyDraft {
  return withChange(draft, { ...changeOf(draft, entry), isDeleted });
}

export function withNewEntry(draft: RedisKeyDraft): RedisKeyDraft {
  if (!isEntriesType(draft.type)) return draft;
  const last = Math.max(0, ...draft.added.map(({ id }) => Number(id)));
  const typed = ENTRY_KINDS[draft.type].columns.map(() => '');
  return { ...draft, added: [...draft.added, { id: String(last + 1), typed }] };
}

export function withNewCell(
  draft: RedisKeyDraft,
  id: string,
  column: number,
  typed: string
): RedisKeyDraft {
  return {
    ...draft,
    added: draft.added.map(entry =>
      entry.id === id
        ? { ...entry, typed: entry.typed.map((cell, i) => (i === column ? typed : cell)) }
        : entry
    )
  };
}

export function withoutNewEntry(draft: RedisKeyDraft, id: string): RedisKeyDraft {
  return { ...draft, added: draft.added.filter(entry => entry.id !== id) };
}

// ── What a draft amounts to ───────────────────

const isFilled = ({ typed }: NewEntry) => typed.some(cell => cell !== '');
const plural = (n: number, noun: string) =>
  `${n} ${n === 1 ? noun : noun.endsWith('y') ? `${noun.slice(0, -1)}ies` : `${noun}s`}`;

interface ChangeCounts {
  readonly edits: number;
  readonly deletes: number;
  readonly inserts: number;
}

/** Counted as the tables count: edits by cell, deletes and inserts by row. */
function countChanges(draft: RedisKeyDraft): ChangeCounts {
  const changes = Object.values(draft.changed);
  const cells = changes
    .filter(({ isDeleted }) => !isDeleted)
    .flatMap(({ typed }) => typed.filter(cell => cell !== undefined));
  const fields = [draft.name, draft.expiry, draft.text].filter(change => change !== undefined);
  return {
    edits: fields.length + cells.length,
    deletes: changes.filter(({ isDeleted }) => isDeleted).length,
    inserts: draft.added.filter(isFilled).length
  };
}

export function changeCount(draft: RedisKeyDraft): number {
  const { edits, deletes, inserts } = countChanges(draft);
  return edits + deletes + inserts;
}

/** "1 unsaved edit", "4 unsaved changes (2 edits, 1 field delete, 1 field insert)". */
export function changesLabel(draft: RedisKeyDraft): string {
  const { edits, deletes, inserts } = countChanges(draft);
  const count = edits + deletes + inserts;
  if (count === 0) return 'No changes';
  const noun = isEntriesType(draft.type) ? ENTRY_KINDS[draft.type].noun : 'value';
  const kinds = [
    { n: edits, what: 'edit' },
    { n: deletes, what: `${noun} delete` },
    { n: inserts, what: `${noun} insert` }
  ].filter(({ n }) => n > 0);
  if (count === 1) return `1 unsaved ${kinds[0].what}`;
  return `${count} unsaved changes (${kinds.map(({ n, what }) => plural(n, what)).join(', ')})`;
}

const ESCAPE_PROBLEM = 'Write a byte as \\x and two hex digits, and a backslash as \\\\.';

function entriesProblem(draft: RedisKeyDraft, entries: readonly RedisEntry[]): string | undefined {
  const changes = Object.values(draft.changed).filter(({ isDeleted }) => !isDeleted);
  const added = draft.added.filter(isFilled);
  const noun = isEntriesType(draft.type) ? ENTRY_KINDS[draft.type].noun : 'entry';
  const hasNames = draft.type !== 'list' && draft.type !== 'stream';
  if (hasNames && [...changes, ...added].some(({ typed }) => typed[0] === '')) {
    return `Fill in the empty ${noun}, or delete it.`;
  }
  if (draft.type === 'zset') {
    const scores = [...changes, ...added].map(({ typed }) => typed[1]);
    if (scores.some(score => score !== undefined && !isRedisScore(score))) {
      return 'A score has to be a number.';
    }
  }
  if (draft.type === 'stream' && added.some(({ typed }) => !parseStreamEntry(typed[1]))) {
    return 'Write the entry as field=value, for example order=1064.';
  }
  const isBadEscape = ({ entry, typed }: EntryChange) =>
    typed.some((cell, i) => cell !== undefined && typedToBase64(cell, entry.cells[i]) === null);
  if (changes.some(isBadEscape)) return ESCAPE_PROBLEM;
  if (!hasNames) return undefined;
  const names = [
    ...changes.flatMap(({ entry, typed }) =>
      typed[0] === undefined ? [] : [typedToBase64(typed[0], entry.cells[0])]
    ),
    ...added.map(({ typed }) => textToBase64(typed[0]))
  ];
  if (new Set(names).size < names.length) return `Two ${noun}s have the same name.`;
  // Also a name that this save would free: all its checks run before its first write.
  const loadedNames = new Set(entries.map(({ cells }) => cells[0].bytes));
  return names.some(name => name !== null && loadedNames.has(name))
    ? `There is already a ${noun} with this name.`
    : undefined;
}

/** Why the draft cannot be saved, or undefined. `entries` are the loaded ones. */
export function draftProblem(
  draft: RedisKeyDraft,
  key: RedisBytes,
  entries: readonly RedisEntry[]
): string | undefined {
  if (draft.name === '') return 'A key needs a name.';
  if (draft.name !== undefined && typedToBase64(draft.name, key) === null) return ESCAPE_PROBLEM;
  if (draft.expiry !== undefined && parseExpiry(draft.expiry) === undefined) {
    return 'Write the time as 30m, 2h or 1d 12h.';
  }
  const { text } = draft;
  if (text && draft.type === REDIS_JSON_TYPE && compactJsonText(text.typed) === null) {
    return 'This is not valid JSON yet.';
  }
  if (text && typedToBase64(text.typed, text.value) === null) return ESCAPE_PROBLEM;
  return entriesProblem(draft, entries);
}

// ── The save ──────────────────────────────────

/** What is written for the typed text: JSON that was on one line goes back on one. */
function textToSave({ value, isPretty, typed }: TextChange): string {
  // The editor adds the line ends of the system it runs on.
  const text = value.display.includes('\r') ? typed : lines(typed);
  const isOneLine = isPretty && !value.display.trim().includes('\n');
  return (isOneLine ? compactJsonText(text) : null) ?? text;
}

/** The bytes a changed text would be saved as; null when an escape in it is wrong. */
export function textChangeBytes(change: TextChange): string | null {
  return typedToBase64(textToSave(change), change.value);
}

function bytesOf(typed: string, loaded?: RedisBytes): string {
  const bytes = typedToBase64(typed, loaded);
  if (bytes === null) throw new Error(ESCAPE_PROBLEM);
  return bytes;
}

function changeEdits(type: string, change: EntryChange): RedisValueEdit[] {
  const { entry, typed, isDeleted } = change;
  const [name, second] = entry.cells;
  const next = entry.cells.map((cell, i) => {
    const text = typed[i];
    return text === undefined ? cell.bytes : bytesOf(text, cell);
  });
  const isRenamed = next[0] !== name.bytes;
  switch (type) {
    case 'hash': {
      const expected = second.bytes;
      if (isDeleted) return [{ kind: 'hash.delete', field: name.bytes, expected }];
      return [
        isRenamed
          ? { kind: 'hash.rename', field: name.bytes, newField: next[0], value: next[1], expected }
          : { kind: 'hash.set', field: name.bytes, value: next[1], expected }
      ];
    }
    case 'list': {
      const expected = name.bytes;
      return [
        isDeleted
          ? { kind: 'list.remove', index: entry.id, expected }
          : { kind: 'list.set', index: entry.id, value: next[0], expected }
      ];
    }
    case 'set':
      return [
        { kind: 'set.remove', member: name.bytes },
        ...(isDeleted ? [] : [{ kind: 'set.add' as const, members: [next[0]] }])
      ];
    case 'zset': {
      const expected = second.display;
      const score = (typed[1] ?? expected).trim();
      if (isDeleted) return [{ kind: 'zset.remove', member: name.bytes, expected }];
      if (!isRenamed) return [{ kind: 'zset.set', member: name.bytes, score, expected }];
      return [
        { kind: 'zset.remove', member: name.bytes, expected },
        { kind: 'zset.set', member: next[0], score, expected: null }
      ];
    }
    case 'stream':
      return isDeleted ? [{ kind: 'stream.delete', id: entry.id }] : [];
    default:
      return [];
  }
}

function inParts(values: readonly string[]): string[][] {
  const parts: string[][] = [];
  for (let at = 0; at < values.length; at += REDIS_EDIT_MAX_ITEMS) {
    parts.push(values.slice(at, at + REDIS_EDIT_MAX_ITEMS));
  }
  return parts;
}

function newEntryEdits(type: string, added: readonly NewEntry[]): RedisValueEdit[] {
  const names = added.map(({ typed }) => textToBase64(typed[0]));
  switch (type) {
    case 'hash':
      return added.map(({ typed }, i) => ({
        kind: 'hash.set',
        field: names[i],
        value: textToBase64(typed[1]),
        expected: null
      }));
    case 'list':
      return inParts(names).map(values => ({ kind: 'list.push', side: 'tail', values }));
    case 'set':
      return inParts(names).map(members => ({ kind: 'set.add', members }));
    case 'zset':
      return added.map(({ typed }, i) => ({
        kind: 'zset.set',
        member: names[i],
        score: typed[1].trim(),
        expected: null
      }));
    case 'stream':
      return added.map(({ typed }) => ({
        kind: 'stream.add',
        fields: parseStreamEntry(typed[1]) ?? []
      }));
    default:
      return [];
  }
}

function textEdits({ text }: RedisKeyDraft): RedisValueEdit[] {
  if (!text) return [];
  const saved = textToSave(text);
  return [
    text.json
      ? { kind: 'json.set', path: text.json.path, value: saved, expected: text.json.expected }
      : {
          kind: 'string.set',
          value: bytesOf(saved, text.value),
          expected: text.value.bytes
        }
  ];
}

/** The save of a draft without a problem (`draftProblem`). */
export function draftSaveRequest(
  draft: RedisKeyDraft,
  { database, key }: { readonly database: number; readonly key: RedisBytes }
): RedisSaveKeyRequest {
  const edits = [
    ...textEdits(draft),
    ...Object.values(draft.changed).flatMap(change => changeEdits(draft.type, change)),
    ...newEntryEdits(draft.type, draft.added.filter(isFilled))
  ];
  const ttlMs = draft.expiry === undefined ? undefined : parseExpiry(draft.expiry);
  return {
    database,
    key: key.bytes,
    type: draft.type,
    edits,
    ...(ttlMs !== undefined && { ttlMs }),
    ...(draft.name !== undefined && { newKey: bytesOf(draft.name, key) })
  };
}

// ── The key's row in the table ────────────────

/** As many entries as the server's own preview shows. */
const PREVIEW_ENTRIES = 5;

const cut = (text: string) =>
  text.length > REDIS_PREVIEW_CHARS ? `${text.slice(0, REDIS_PREVIEW_CHARS)}…` : text;

/** The start of the value as the draft would leave it; undefined where the draft does not change the value. */
export function draftPreview(
  draft: RedisKeyDraft,
  entries: readonly RedisEntry[],
  hasMore: boolean
): string | undefined {
  if (draft.text) {
    const isPart = draft.text.json !== undefined && draft.text.json.path !== '$';
    return isPart ? undefined : cut(textToSave(draft.text));
  }
  const added = draft.added.filter(isFilled);
  if (draft.type === 'stream' || (added.length === 0 && Object.keys(draft.changed).length === 0)) {
    return undefined;
  }
  const left = entries.flatMap(entry => {
    const change = draft.changed[entry.id];
    if (change?.isDeleted) return [];
    return [entry.cells.map((cell, i) => change?.typed[i] ?? cell.display)];
  });
  const all = [...left, ...added.map(({ typed }) => typed)].map(cells => cells.join(': '));
  const isPart = all.length > PREVIEW_ENTRIES || hasMore;
  return cut([...all.slice(0, PREVIEW_ENTRIES), ...(isPart ? ['…'] : [])].join(', '));
}
