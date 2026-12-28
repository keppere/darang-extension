import { describe, expect, it } from 'vitest';
import { cellDraft, formatCellText, readCell } from './cellEdit';
import { readValueText } from './mongoFilterText';
import type { MongoValue, MongoValueKind } from './mongoValue';

function value(text: string): MongoValue {
  const read = readValueText(text);
  if (!read.ok) throw new Error(read.error.message);
  return read.value;
}

const typed = (old: string | undefined, text: string, column?: MongoValueKind) =>
  readCell(old === undefined ? undefined : value(old), column, text);

describe('a value edited in its cell', () => {
  it.each([
    ['"open"', 'open', 'string', false],
    ['NumberInt(5)', '5', 'int32', false],
    ['NumberLong("5")', '5', 'int64', false],
    ['NumberDecimal("1.50")', '1.50', 'decimal128', false],
    ['{ city: "Berlin" }', '{ city: "Berlin" }', 'object', true],
    ['["a", "b"]', '["a", "b"]', 'array', true]
  ])('writes %s as %s', (shell, text, typeName, isShellText) => {
    expect(cellDraft(value(shell))).toMatchObject({ text, typeName, isShellText });
  });

  it('keeps the type of what was there', () => {
    expect(typed('NumberLong("5")', '7')).toEqual({ ok: true, value: value('NumberLong("7")') });
    expect(typed('NumberInt(5)', 'seven')).toMatchObject({ ok: false });
    expect(typed('"5"', '7')).toEqual({ ok: true, value: value('"7"') });
    expect(typed('{ a: 1 }', '[1]')).toMatchObject({ ok: false });
  });

  it('reads a date with or without its constructor', () => {
    const old = 'ISODate("2026-01-31T10:00:00Z")';
    const expected = { ok: true, value: value('ISODate("2026-02-01T00:00:00Z")') };
    expect(typed(old, '2026-02-01')).toEqual(expected);
    expect(typed(old, 'ISODate("2026-02-01")')).toEqual(expected);
  });

  it('gives an empty cell the type of its column', () => {
    expect(cellDraft(undefined, 'long')).toMatchObject({ text: '', typeName: 'int64' });
    expect(typed(undefined, '7', 'long')).toEqual({ ok: true, value: value('NumberLong("7")') });
    expect(typed('null', '7', 'string')).toEqual({ ok: true, value: value('"7"') });
    expect(cellDraft(undefined, 'bool').choices).toEqual(['true', 'false']);
    expect(typed(undefined, '{ a: 1 }', 'object')).toEqual({ ok: true, value: value('{ a: 1 }') });
  });

  it('takes the type from the text where no column says it', () => {
    expect(typed(undefined, 'NumberInt(7)')).toEqual({ ok: true, value: value('NumberInt(7)') });
    expect(typed(undefined, 'two words')).toEqual({ ok: true, value: value('"two words"') });
  });

  it('only shows what cannot be typed', () => {
    expect(cellDraft(value('MinKey()'))).toMatchObject({ text: 'MinKey', isReadOnly: true });
    expect(cellDraft(value('BinData(6, "AAAA")'))).toMatchObject({ isReadOnly: true });
  });

  it('lays shell text out, and says what is wrong with it', () => {
    const long = `{ first: "${'a'.repeat(60)}", second: "${'b'.repeat(60)}" }`;
    expect(formatCellText(long).split('\n')).toHaveLength(4);
    expect(() => formatCellText('{ a: ')).toThrow();
  });
});
