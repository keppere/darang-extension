import { describe, expect, it } from 'vitest';
import { redisBytesFromBase64, textToBase64 } from '../redisEditBytes';
import { parseStreamEntry, type RedisEntry } from './redisEntries';
import {
  changesLabel,
  draftPreview,
  draftProblem,
  draftSaveRequest,
  emptyDraft,
  isEmptyDraft,
  shownText,
  withCell,
  withDeleted,
  withExpiry,
  withName,
  withNewCell,
  withNewEntry,
  withPretty,
  withText,
  withoutNewEntry,
  type LoadedText,
  type RedisKeyDraft
} from './redisKeyDraft';

const b64 = textToBase64;
const bytes = (text: string) => redisBytesFromBase64(b64(text));
const key = bytes('cart:maya');
const entry = (...cells: string[]): RedisEntry => ({
  id: b64(cells[0]),
  cells: cells.map(bytes)
});
const saved = (draft: RedisKeyDraft) => draftSaveRequest(draft, { database: 0, key });

function withAdded(draft: RedisKeyDraft, ...cells: string[]): RedisKeyDraft {
  const added = withNewEntry(draft);
  const id = added.added.at(-1)?.id ?? '';
  return cells.reduce((next, cell, i) => withNewCell(next, id, i, cell), added);
}

describe('a draft', () => {
  it('is empty again when everything typed is what it was', () => {
    const milk = entry('milk', 'oat');
    const loaded: LoadedText = { value: bytes('{"a":1}'), isPretty: true };
    let draft = withName(emptyDraft('hash'), key, 'x');
    draft = withExpiry(draft, '1800000', '1h');
    draft = withCell(draft, milk, 1, 'soy');
    draft = withText(draft, loaded, '{}');
    expect(isEmptyDraft(draft)).toBe(false);
    draft = withName(draft, key, 'cart:maya');
    draft = withExpiry(draft, '1800000', '30m');
    draft = withCell(draft, milk, 1, 'oat');
    draft = withText(draft, loaded, '{\r\n  "a": 1\r\n}');
    expect(isEmptyDraft(draft)).toBe(true);
  });

  it('counts edits by cell and rows by row, in the words of the tables', () => {
    let draft = withCell(emptyDraft('hash'), entry('milk', 'oat'), 1, 'soy');
    expect(changesLabel(draft)).toBe('1 unsaved edit');
    draft = withExpiry(draft, '-1', '30m');
    draft = withDeleted(draft, entry('size', 'L'), true);
    draft = withAdded(draft, 'note', 'hot');
    expect(changesLabel(draft)).toBe('4 unsaved changes (2 edits, 1 field delete, 1 field insert)');
    expect(changesLabel(withNewEntry(emptyDraft('list')))).toBe('No changes');
    expect(changesLabel(withAdded(withAdded(emptyDraft('list'), 'a'), 'b'))).toBe(
      '2 unsaved changes (2 entry inserts)'
    );
  });

  it('brings a deleted entry back with what was typed in it', () => {
    const milk = entry('milk', 'oat');
    const typed = withCell(emptyDraft('hash'), milk, 1, 'soy');
    const deleted = withDeleted(typed, milk, true);
    expect(saved(deleted).edits).toEqual([
      { kind: 'hash.delete', field: b64('milk'), expected: b64('oat') }
    ]);
    expect(withDeleted(deleted, milk, false)).toEqual(typed);
  });

  it('takes a new entry back', () => {
    const draft = withAdded(emptyDraft('set'), 'a');
    expect(isEmptyDraft(withoutNewEntry(draft, draft.added[0].id))).toBe(true);
  });
});

describe('what stops a save', () => {
  it.each([
    ['A key needs a name.', withName(emptyDraft('string'), key, '')],
    ['Write the time as 30m, 2h or 1d 12h.', withExpiry(emptyDraft('string'), '-1', 'soon')],
    [
      'This is not valid JSON yet.',
      withText(emptyDraft('ReJSON-RL'), { value: bytes('{}'), isPretty: true }, '{')
    ],
    ['A score has to be a number.', withCell(emptyDraft('zset'), entry('ann', '3'), 1, 'x')],
    ['A score has to be a number.', withAdded(emptyDraft('zset'), 'bob')],
    [
      'Fill in the empty field, or delete it.',
      withCell(emptyDraft('hash'), entry('f', 'v'), 0, '')
    ],
    ['Two members have the same name.', withAdded(withAdded(emptyDraft('set'), 'a'), 'a')],
    [
      'Write the entry as field=value, for example order=1064.',
      withNewCell(withNewEntry(emptyDraft('stream')), '1', 1, 'order')
    ]
  ])('%s', (problem, draft) => {
    expect(draftProblem(draft, key, [])).toBe(problem);
  });

  it('is not an empty hash value, a string that is no JSON, or a new row nobody filled in', () => {
    expect(draftProblem(withAdded(emptyDraft('hash'), 'note'), key, [])).toBeUndefined();
    expect(draftProblem(withNewEntry(emptyDraft('zset')), key, [])).toBeUndefined();
    const loaded = { value: bytes('{}'), isPretty: true };
    expect(draftProblem(withText(emptyDraft('string'), loaded, '{'), key, [])).toBeUndefined();
    const emptied = withCell(emptyDraft('list'), entry('job'), 0, '');
    expect(draftProblem(emptied, key, [])).toBeUndefined();
  });

  it('is a name that a loaded entry has, even one that this save would free', () => {
    const [a, b] = [entry('a'), entry('b')];
    const isTaken = (draft: RedisKeyDraft) => draftProblem(draft, key, [a, b]);
    const renamed = withCell(emptyDraft('set'), a, 0, 'b');
    expect(isTaken(renamed)).toBe('There is already a member with this name.');
    expect(isTaken(withDeleted(renamed, b, true))).toBe(
      'There is already a member with this name.'
    );
    expect(isTaken(withAdded(emptyDraft('set'), 'a'))).toBe(
      'There is already a member with this name.'
    );
    expect(isTaken(withCell(emptyDraft('set'), a, 0, 'c'))).toBeUndefined();
  });
});

describe('the save request', () => {
  it('carries name and expiry, and null for an expiry that was removed', () => {
    const draft = withExpiry(withName(emptyDraft('string'), key, 'cart:noor'), '5000', '');
    expect(saved(draft)).toEqual({
      database: 0,
      key: key.bytes,
      type: 'string',
      edits: [],
      ttlMs: null,
      newKey: b64('cart:noor')
    });
    expect(saved(withName(emptyDraft('string'), key, 'x'))).not.toHaveProperty('ttlMs');
  });

  it('renames a field together with its value', () => {
    const milk = entry('milk', 'oat');
    const draft = withCell(withCell(emptyDraft('hash'), milk, 0, 'drink'), milk, 1, 'tea');
    expect(saved(draft).edits).toEqual([
      {
        kind: 'hash.rename',
        field: b64('milk'),
        newField: b64('drink'),
        value: b64('tea'),
        expected: b64('oat')
      }
    ]);
  });

  it('changes list entries at their index and adds new ones at the end, in parts the server takes', () => {
    let draft = withCell(emptyDraft('list'), { id: '3', cells: [bytes('a')] }, 0, 'b');
    draft = {
      ...draft,
      added: Array.from({ length: 1500 }, (_, i) => ({ id: String(i), typed: [`v${i}`] }))
    };
    const { edits } = saved(draft);
    expect(edits[0]).toEqual({ kind: 'list.set', index: '3', value: b64('b'), expected: b64('a') });
    expect(edits.slice(1).map(edit => 'values' in edit && edit.values.length)).toEqual([1000, 500]);
  });

  it('moves a member under its new name', () => {
    expect(saved(withCell(emptyDraft('set'), entry('a'), 0, 'b')).edits).toEqual([
      { kind: 'set.remove', member: b64('a') },
      { kind: 'set.add', members: [b64('b')] }
    ]);
    expect(saved(withCell(emptyDraft('zset'), entry('ann', '3'), 0, 'eve')).edits).toEqual([
      { kind: 'zset.remove', member: b64('ann'), expected: '3' },
      { kind: 'zset.set', member: b64('eve'), score: '3', expected: null }
    ]);
    expect(saved(withCell(emptyDraft('zset'), entry('ann', '3'), 1, ' 4 ')).edits).toEqual([
      { kind: 'zset.set', member: b64('ann'), score: '4', expected: '3' }
    ]);
  });

  it('puts JSON back on one line where it was on one, with every digit', () => {
    const loaded: LoadedText = { value: bytes('{"id":12345678901234567890}'), isPretty: true };
    const typed = shownText(loaded).replace('}', ',\n  "x": 1\n}');
    expect(saved(withText(emptyDraft('string'), loaded, typed)).edits).toEqual([
      {
        kind: 'string.set',
        value: b64('{"id":12345678901234567890,"x":1}'),
        expected: loaded.value.bytes
      }
    ]);
  });

  it('keeps the line ends the text had', () => {
    const save = (value: string, typed: string) => {
      const draft = withText(emptyDraft('string'), { value: bytes(value), isPretty: false }, typed);
      const [edit] = saved(draft).edits;
      return edit.kind === 'string.set' && Buffer.from(edit.value, 'base64').toString();
    };
    expect(save('a', 'a\r\nb')).toBe('a\nb');
    expect(save('a\r\nb', 'a\r\nb\r\nc')).toBe('a\r\nb\r\nc');
  });

  it('writes a JSON value at its path, against what the server answered for it', () => {
    const json = { path: '$.a', expected: '[1]' };
    const draft = withText(
      emptyDraft('ReJSON-RL'),
      { value: bytes('1'), isPretty: false, json },
      '2'
    );
    expect(saved(draft).edits).toEqual([
      { kind: 'json.set', path: '$.a', value: '2', expected: '[1]' }
    ]);
  });

  it('writes back the bytes of a binary value', () => {
    const binary = redisBytesFromBase64(Buffer.from([0xff, 0x41]).toString('base64'));
    const draft = withText(emptyDraft('string'), { value: binary, isPretty: false }, '\\xffB');
    const [edit] = saved(draft).edits;
    expect(edit).toMatchObject({ value: Buffer.from([0xff, 0x42]).toString('base64') });
  });
});

describe('a change that is there already', () => {
  it('keeps what it was made to when the value is read again, or at another path', () => {
    const atName: LoadedText = {
      value: bytes('"Ann"'),
      isPretty: false,
      json: { path: '$.name', expected: '["Ann"]' }
    };
    const document: LoadedText = {
      value: bytes('{"name":"Ann"}'),
      isPretty: false,
      json: { path: '$', expected: '[{"name":"Ann"}]' }
    };
    const first = withText(emptyDraft('ReJSON-RL'), atName, '"An"');
    expect(saved(withText(first, document, '"Anna"')).edits).toEqual([
      { kind: 'json.set', path: '$.name', value: '"Anna"', expected: '["Ann"]' }
    ]);
    expect(isEmptyDraft(withText(first, document, '"Ann"'))).toBe(true);
  });

  it('is none when only an escape is written in another way', () => {
    const binary = redisBytesFromBase64(Buffer.from([0xff]).toString('base64'));
    expect(isEmptyDraft(withName(emptyDraft('hash'), binary, '\\xFF'))).toBe(true);
    const field = { id: binary.bytes, cells: [binary, bytes('1')] };
    expect(isEmptyDraft(withCell(emptyDraft('hash'), field, 0, '\\xFF'))).toBe(true);
    expect(withName(emptyDraft('hash'), binary, '\\xf').name).toBe('\\xf');
  });
});

describe('text that is JSON', () => {
  it('takes the change along to the other view', () => {
    const loaded: LoadedText = { value: bytes('{"a":1}'), isPretty: true };
    const draft = withText(emptyDraft('string'), loaded, '{\n  "a": 2\n}');
    const asText = withPretty(draft, false);
    expect(asText.text).toMatchObject({ isPretty: false, typed: '{"a":2}' });
    expect(withPretty(asText, true).text?.typed).toBe('{\n  "a": 2\n}');
  });
});

describe('a stream entry as it is typed', () => {
  const read = (typed: string) =>
    parseStreamEntry(typed)?.map(({ field, value }) =>
      [field, value].map(part => Buffer.from(part, 'base64').toString())
    );
  it('goes from one field to the next', () => {
    expect(read('order=1064 note=no sugar please  size=')).toEqual([
      ['order', '1064'],
      ['note', 'no sugar please'],
      ['size', '']
    ]);
    expect(read('url=a?b=c')).toEqual([['url', 'a?b=c']]);
    expect(read('no field')).toBeUndefined();
    expect(read('oops order=1')).toBeUndefined();
    expect(read('')).toBeUndefined();
  });
});

describe('the start of the value for the key row', () => {
  const entries = [entry('milk', 'oat'), entry('size', 'L')];
  it('shows the entries as they would be saved', () => {
    let draft = withCell(emptyDraft('hash'), entries[0], 1, 'soy');
    draft = withAdded(withDeleted(draft, entries[1], true), 'note', 'hot');
    expect(draftPreview(draft, entries, false)).toBe('milk: soy, note: hot');
    expect(draftPreview(draft, entries, true)).toBe('milk: soy, note: hot, …');
    const emptied = withDeleted(
      withDeleted(emptyDraft('hash'), entries[0], true),
      entries[1],
      true
    );
    expect(draftPreview(emptied, entries, true)).toBe('…');
  });
  it('is only the start of a long text', () => {
    const loaded = { value: bytes('a'), isPretty: false };
    const draft = withText(emptyDraft('string'), loaded, 'x'.repeat(5000));
    expect(draftPreview(draft, [], false)).toBe(`${'x'.repeat(200)}…`);
  });
  it('stays the server’s when the value is not changed', () => {
    expect(draftPreview(withName(emptyDraft('hash'), key, 'x'), entries, false)).toBeUndefined();
  });
});
