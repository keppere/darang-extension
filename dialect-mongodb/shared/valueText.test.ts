import { describe, expect, it } from 'vitest';
import { mongoArray, mongoObject, mongoString, type MongoValue } from './mongoValue';
import { cellText, previewText, typeLabel } from './valueText';

const int = (text: string): MongoValue => ({ kind: 'int', text });

describe('typeLabel', () => {
  it('tells number types and binary subtypes apart', () => {
    expect(typeLabel(int('1'))).toBe('int32');
    expect(typeLabel({ kind: 'long', text: '1' })).toBe('int64');
    expect(typeLabel({ kind: 'binary', base64: '', subtype: 4 })).toBe('UUID');
    expect(typeLabel({ kind: 'binary', base64: '', subtype: 6 })).toBe('encrypted');
    expect(typeLabel({ kind: 'binary', base64: '', subtype: 0 })).toBe('binary');
  });
});

describe('previewText', () => {
  it('writes a small value whole', () => {
    const value = mongoObject([
      ['a b', mongoArray([int('1'), mongoString('x')])],
      ['c', mongoObject()]
    ]);
    expect(previewText(value)).toBe('{ "a b": [1, "x"], c: {} }');
  });

  it('stops after the room it has', () => {
    const items = Array.from({ length: 100_000 }, (_, at) => int(String(at)));
    expect(previewText(mongoArray(items), 10)).toBe('[0, 1, 2, 3, …]');
    expect(previewText(mongoString('x'.repeat(50)), 5)).toBe('"xxxxx"…');
    expect(previewText(mongoObject([['k'.repeat(50), int('1')]]), 5)).toBe('{ kkkkk…: 1 }');
  });
});

describe('cellText', () => {
  it('shows scalars without their constructor', () => {
    expect(cellText({ kind: 'objectId', hex: 'a'.repeat(24) })).toBe('a'.repeat(24));
    expect(cellText({ kind: 'date', ms: '0' })).toBe('1970-01-01T00:00:00.000Z');
    expect(cellText({ kind: 'date', ms: '9223372036854775807' })).toContain('NumberLong');
    expect(cellText({ kind: 'long', text: '9007199254740993' })).toBe('9007199254740993');
    expect(cellText(mongoString('plain'))).toBe('plain');
  });

  it('keeps null and an empty string apart from a missing field', () => {
    expect(cellText({ kind: 'null' })).toBeNull();
    expect(cellText(mongoString(''))).toBe('""');
  });
});
