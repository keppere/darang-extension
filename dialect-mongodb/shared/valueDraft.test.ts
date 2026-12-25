import { describe, expect, it } from 'vitest';
import { readValueText } from './mongoFilterText';
import { mongoString, type MongoValue, type MongoValueKind } from './mongoValue';
import { draftAs, draftOf, offeredKinds, readDraft } from './valueDraft';

function value(text: string): MongoValue {
  const read = readValueText(text);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

const NOW = Date.UTC(2026, 0, 2);

describe('a draft', () => {
  it.each([
    '5',
    'Long("5")',
    'Double(5)',
    'Decimal128("5.00")',
    '"text"',
    'true',
    'null',
    'undefined',
    'MinKey()',
    'ISODate("2026-01-02T03:04:05.678Z")',
    'ObjectId("65f000000000000000000001")',
    'UUID("00112233-4455-6677-8899-aabbccddeeff")',
    'BinData(0, "aGk=")',
    '/a+/i',
    'Timestamp({ t: 1, i: 2 })',
    '{ a: Long("1"), b: [1, { c: null }] }'
  ])('gives back the value it was opened with: %s', text => {
    const original = value(text);
    expect(readDraft(draftOf(original))).toEqual({ ok: true, value: original });
  });

  it('keeps a carriage return, which a text area would lose', () => {
    const original = mongoString('a\r\nb');
    const draft = draftOf(original);
    expect(draft.text).toBe('"a\\r\\nb"');
    expect(readDraft(draft)).toEqual({ ok: true, value: original });
  });

  it.each<[MongoValueKind, string, string]>([
    ['int', '3000000000', 'choose int64'],
    ['int', '1.5', 'whole number'],
    ['long', '9223372036854775808', '64 bits'],
    ['double', '1e999', 'such as 1.5'],
    ['double', 'abc', 'such as 1.5'],
    ['decimal', '1.23456789012345678901234567890123456', '34 digits'],
    ['bool', 'yes', 'true or false']
  ])('refuses text that is no %s: %s', (kind, text, message) => {
    const read = readDraft({ kind, syntax: 'plain', text });
    expect(read).toMatchObject({ ok: false, message: expect.stringContaining(message) });
  });

  it('says where shell text is wrong, and refuses a value of another type', () => {
    const broken = readDraft({ kind: 'array', syntax: 'shell', text: '[1, }' });
    expect(broken).toMatchObject({ ok: false, problem: { line: 1, column: 5 } });
    const other = readDraft({ kind: 'date', syntax: 'shell', text: '5' });
    expect(other).toMatchObject({ ok: false, message: expect.stringContaining('int32') });
    const two = readDraft({ kind: 'array', syntax: 'shell', text: '[1] 5' });
    expect(two).toMatchObject({ ok: false, message: 'Nothing can follow the value' });
  });

  it.each([
    ['2024-03-01', '2024-03-01T00:00:00Z'],
    ['"2024-03-01"', '2024-03-01T00:00:00Z'],
    [' 2024-03-01T10:00:00Z ', '2024-03-01T10:00:00Z'],
    ['2024-03-01T10:00', '2024-03-01T10:00:00Z'],
    ["'2024-03-01T10:00:00.5+02:00'", '2024-03-01T08:00:00.500Z']
  ])('takes %s for a date', (text, expected) => {
    expect(readDraft({ kind: 'date', syntax: 'shell', text })).toEqual({
      ok: true,
      value: value(`ISODate("${expected}")`)
    });
  });

  it.each(['', '"soon"', 'tomorrow', '2024-13-01', '01/03/2024'])(
    'says how to write a date instead of %s',
    text => {
      const read = readDraft({ kind: 'date', syntax: 'shell', text });
      expect(read).toEqual({
        ok: false,
        message: 'Write a date as 2026-01-31T10:00:00Z or ISODate("2026-01-31T10:00:00Z").'
      });
    }
  );

  it('does not write encrypted values', () => {
    const draft = { kind: 'binary' as const, syntax: 'shell' as const, text: 'BinData(6, "aGk=")' };
    expect(readDraft(draft)).toMatchObject({ ok: false });
  });
});

describe('another type', () => {
  it.each<[string, MongoValueKind, string]>([
    ['5', 'long', 'Long("5")'],
    ['5', 'string', '"5"'],
    ['Double(5)', 'int', '5'],
    ['"12.50"', 'decimal', 'Decimal128("12.50")'],
    ['"2026-01-02"', 'date', 'ISODate("2026-01-02T00:00:00Z")'],
    ['ObjectId("65f000000000000000000001")', 'string', '"65f000000000000000000001"'],
    ['"65f000000000000000000001"', 'objectId', 'ObjectId("65f000000000000000000001")']
  ])('keeps what the value says: %s as %s', (text, kind, expected) => {
    const read = readDraft(draftAs(draftOf(value(text)), kind, NOW));
    expect(read).toEqual({ ok: true, value: value(expected) });
  });

  it('starts anew where the value does not fit the type', () => {
    expect(draftAs(draftOf(value('"abc"')), 'int', NOW).text).toBe('0');
    expect(draftAs(draftOf(value('1.5')), 'int', NOW).text).toBe('0');
    expect(draftAs(draftOf(value('5')), 'date', NOW).text).toBe(
      'ISODate("2026-01-02T00:00:00.000Z")'
    );
    expect(draftAs(draftOf(value('5')), 'array', NOW).text).toBe('[]');
  });

  it('offers a type of an old document only where it is already', () => {
    expect(offeredKinds('int').some(({ value: kind }) => kind === 'symbol')).toBe(false);
    expect(offeredKinds('symbol')[0]).toEqual({ value: 'symbol', label: 'symbol' });
  });
});
