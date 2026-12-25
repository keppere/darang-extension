import { describe, expect, it } from 'vitest';
import { readEjsonObject, writeEjson } from '../mongoEjson';
import {
  csvCellText,
  csvColumnsProblem,
  csvDocument,
  fieldAt,
  guessCsvType,
  type CsvColumn,
  type CsvType,
  type EmptyCells
} from './csvColumns';
import { bestDelimiter, readCsvRecord } from './csvText';

const columns = (...names: string[]): CsvColumn[] =>
  names.map(name => {
    const [path, type = 'string'] = name.split(':');
    return { name: path, type: type as CsvType };
  });

function made(cells: string[], names: string[], emptyCells: EmptyCells = 'omit') {
  const result = csvDocument(cells, columns(...names), emptyCells);
  return result.ok ? writeEjson(result.document) : result.problem;
}

describe('a CSV record', () => {
  it.each([
    ['a,b', ['a', 'b']],
    ['"a,1","b ""c""",', ['a,1', 'b "c"', '']],
    ['', ['']],
    ['""', ['']],
    ['5" pipe,x', ['5" pipe', 'x']]
  ])('is cut into its cells: %s', (text, cells) => {
    expect(readCsvRecord(text, ',')).toEqual({ ok: true, cells });
  });

  it('has a problem when a quoted cell goes on after its quote', () => {
    expect(readCsvRecord('x,"a"b', ',')).toEqual({
      ok: false,
      problem: 'Cell 2 has text after its closing quote.'
    });
  });

  it('gives away its delimiter', () => {
    expect(bestDelimiter(() => 'a;b;"c,d,e,f"')).toBe(';');
    expect(bestDelimiter(() => 'a\tb')).toBe('\t');
    expect(bestDelimiter(() => 'alone')).toBe(',');
  });
});

describe('a field as a cell', () => {
  const document = readEjsonObject(
    '{"a":{"b":[{"c":{"$numberInt":"7"}}],"x.y":true},"n":null,"tags":["p",{"$numberLong":"2"}],' +
      '"when":{"$date":{"$numberLong":"0"}},"id":{"$oid":"0123456789abcdef01234567"}}'
  );
  const cell = (path: string) => csvCellText(fieldAt(document, path));

  it('is found by its dotted path, also inside arrays and when its own name has a dot', () => {
    expect(cell('a.b.0.c')).toBe('7');
    expect(cell('a.x.y')).toBe('true');
  });

  it('is empty when it is null or missing', () => {
    expect([cell('n'), cell('gone'), cell('a.b.c'), cell('a.b.9')]).toEqual(['', '', '', '']);
  });

  it('is Extended JSON for arrays and documents, plain text for the rest', () => {
    expect(cell('tags')).toBe('["p",2]');
    expect(cell('a')).toBe('{"b":[{"c":7}],"x.y":true}');
    expect(cell('when')).toBe('1970-01-01T00:00:00.000Z');
    expect(cell('id')).toBe('0123456789abcdef01234567');
  });
});

describe('the type of a column', () => {
  it.each<[CsvType, string[]]>([
    ['int', ['1', '-5', '']],
    ['long', ['1', '3000000000']],
    ['double', ['1', '2.5']],
    ['bool', ['true', 'FALSE']],
    ['date', ['2026-01-31', '2026-01-31T10:00:00Z']],
    ['objectId', ['0123456789abcdef01234567']],
    ['json', ['[1]', '{"a":1}']],
    ['string', ['007', '12']],
    ['string', ['00.5']],
    ['string', ['NaN']],
    ['string', ['+34 600']],
    ['string', ['', '']],
    ['string', ['[1', '{']]
  ])('is %s for %j', (type, cells) => {
    expect(guessCsvType(cells)).toBe(type);
  });
});

describe('a CSV record as a document', () => {
  it('has the types of its columns, and nested documents from dotted names', () => {
    expect(
      made(
        ['1', '2', '3', 'x', '[1,"a"]', '1.10', 'dropped'],
        ['a.b:int', 'c:long', 'a.d.e:double', 'a.f', 'g:json', 'h:decimal', 'i:skip']
      )
    ).toBe(
      '{"a":{"b":{"$numberInt":"1"},"d":{"e":{"$numberDouble":"3"}},"f":"x"},"c":{"$numberLong":"2"},' +
        '"g":[{"$numberInt":"1"},"a"],"h":{"$numberDecimal":"1.10"}}'
    );
  });

  it('takes whole numbers with a sign or leading zeros once the user chose the type', () => {
    const [seven, minus] = ['{"$numberInt":"7"}', '{"$numberLong":"-7"}'];
    expect(made(['007', '-07', '+7', '0'], ['a:int', 'b:long', 'c:int', 'd:int'])).toBe(
      `{"a":${seven},"b":${minus},"c":${seven},"d":{"$numberInt":"0"}}`
    );
  });

  it('does with empty cells what the user chose', () => {
    expect(made(['', '1'], ['a.b:int', 'c:int'])).toBe('{"c":{"$numberInt":"1"}}');
    expect(made([''], ['a.b:int'], 'null')).toBe('{"a":{"b":null}}');
    expect(made([''], ['a:int'], 'text')).toBe('{"a":""}');
  });

  it('says which cell does not have the type of its column, and when cells are missing', () => {
    expect(made(['x'], ['price:int'])).toBe(
      '"price" should be a whole number of 32 bits, not "x".'
    );
    expect(made(['1'], ['a', 'b'])).toBe('It has 1 cell instead of 2.');
  });

  it('holds a field named __proto__ like any other', () => {
    expect(made(['1', '2'], ['__proto__.a', '__proto__.b'])).toBe(
      '{"__proto__":{"a":"1","b":"2"}}'
    );
  });
});

describe('column names that make no document', () => {
  it.each([
    [['a', 'b', 'a'], 'Two columns are named "a".'],
    [['a', ''], 'Column 2 has no name.'],
    [['a..b'], '"a..b" is not a field path: a name is missing next to a dot.'],
    [['a.b', 'a'], '"a" cannot hold a value and also the field "a.b". Leave one of the two out.'],
    [['a:skip'], 'Every column is left out, so there is nothing to import.']
  ])('%j', (names, problem) => {
    expect(csvColumnsProblem(columns(...names))).toBe(problem);
  });

  it('are fine once the column in the way is left out', () => {
    expect(csvColumnsProblem(columns('a.b', 'a:skip', 'c', 'c:skip'))).toBeUndefined();
  });
});
