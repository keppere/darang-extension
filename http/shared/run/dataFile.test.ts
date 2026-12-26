import { describe, expect, it } from 'vitest';
import { dataPreview, MAX_DATA_COLUMNS, parseDataFile } from './dataFile';
import { MAX_ITERATIONS } from './runLimits';

const data = (name: string, text: string) => {
  const parsed = parseDataFile(name, text);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.data;
};
const problem = (name: string, text: string) => {
  const parsed = parseDataFile(name, text);
  return parsed.ok ? undefined : parsed.message;
};

describe('a CSV file', () => {
  it('is read with quotes, line breaks in cells, empty lines and any line ending', () => {
    const text = '\uFEFFid, name \r\n1,"Ann ""A"", \nLtd"\r\n\r\n2,\n3';
    expect(data('a.csv', text)).toEqual({
      columns: ['id', 'name'],
      rows: [
        ['1', 'Ann "A", \nLtd'],
        ['2', ''],
        ['3', undefined]
      ]
    });
  });

  it.each([
    ['a;b\n1,5;2', ['1,5', '2']],
    ['a\tb\n1\t2', ['1', '2']],
    ['"a,x";b\n1;2', ['1', '2']]
  ])('finds its separator: %j', (text, row) => {
    expect(data('a.txt', text).rows).toEqual([row]);
  });

  it.each([
    ['', 'The file is empty.'],
    ['a,b\n', 'no rows'],
    ['a,,b\n1,2,3', 'Column 2 has no name'],
    ['a,a\n1,2', 'Two columns are called "a"'],
    ['a,b\n1,2\n1,2,3', 'Line 3 has 3 values'],
    ['a\n"1', 'line 2 is never closed'],
    ['a\n"1"2', 'Line 2 has text after a closing quote']
  ])('says what is wrong with %j', (text, message) => {
    expect(problem('a.csv', text)).toContain(message);
  });

  it('takes a quoted empty value of a single column for a row', () => {
    expect(data('a.csv', 'name\n""\n\nb\n').rows).toEqual([[''], ['b']]);
  });

  it('has limits', () => {
    expect(data('a.csv', 'a\n' + '1\n'.repeat(MAX_ITERATIONS)).rows).toHaveLength(MAX_ITERATIONS);
    expect(problem('a.csv', 'a\n' + '1\n'.repeat(MAX_ITERATIONS + 1))).toContain('10,000 rows');
    const wide = Array.from({ length: MAX_DATA_COLUMNS + 1 }, (_, i) => `c${i}`).join(',');
    expect(problem('a.csv', `${wide}\n1`)).toContain('columns');
    expect(problem('a.csv', `a\n${','.repeat(1_000_000)}`)).toContain('Line 2 has too many values');
  });
});

describe('a JSON file', () => {
  it('keeps every digit, and tells a missing value from an empty one', () => {
    const text = `[{"id": 12345678901234567890, "name": "", "tags": ["a", 1]},
      {"id": 1.10, "name": null, "__proto__": true}]`;
    expect(data('a.json', text)).toEqual({
      columns: ['id', 'name', 'tags', '__proto__'],
      rows: [
        ['12345678901234567890', '', '["a",1]', undefined],
        ['1.10', undefined, undefined, 'true']
      ]
    });
  });

  it('is refused when it holds more values than are read', () => {
    const wide = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`c${i}`, i]));
    const text = JSON.stringify(Array.from({ length: 8000 }, () => wide));
    expect(problem('a.json', text)).toContain('too many values');
  });

  it('may have one object per line', () => {
    expect(data('a.jsonl', '{"a":1}\n{"a":2}').rows).toEqual([['1'], ['2']]);
  });

  it.each([
    ['{"a":', 'not valid JSON'],
    ['[]', 'empty'],
    ['[1,2]', 'list of objects'],
    ['{"rows":[{"a":1}]}', 'list of objects'],
    ['[' + '{"a":1},'.repeat(MAX_ITERATIONS) + '{"a":1}]', '10,000 rows']
  ])('says what is wrong', (text, message) => {
    expect(problem('a.json', text)).toContain(message);
  });
});

it('shows the first rows only, with long values cut', () => {
  const rows = Array.from({ length: 9 }, () => ['x'.repeat(500), undefined]);
  const preview = dataPreview('d', 'a.csv', { columns: ['a', 'b'], rows });
  expect(preview.rowCount).toBe(9);
  expect(preview.firstRows).toHaveLength(5);
  expect(preview.firstRows[0]).toEqual([`${'x'.repeat(200)}…`, undefined]);
});
