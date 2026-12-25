import { describe, expect, it } from 'vitest';
import { writeEjson } from '../mongoEjson';
import { MAX_NESTING, readImportDocument } from './importDocument';
import type { MongoFileLayout } from './ops';

const LINES: MongoFileLayout = { kind: 'lines' };

function read(text: string, layout: MongoFileLayout = LINES): string {
  const result = readImportDocument({ line: 5, text }, layout);
  expect(result.line).toBe(5);
  return result.ok ? writeEjson(result.document) : `! ${result.reason}`;
}

const nested = (levels: number) => `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`;

describe('readImportDocument', () => {
  it('reads a document, with the space and the carriage return around it', () => {
    expect(read(' {"a":1}\r')).toBe('{"a":{"$numberInt":"1"}}');
  });

  it('says where the text is broken', () => {
    expect(read('{"a":1')).toBe('! Expected "," or "}" (character 7).');
    expect(read('{\n "a": x\n}')).toBe('! Expected a JSON value (line 6, character 7).');
    expect(read('5')).toBe('! A document in { } is expected here (character 1).');
  });

  it('refuses a field that is there twice, at any depth', () => {
    expect(read('{"a":[{"b":1,"b":2}]}')).toBe('! It has the field "b" twice.');
  });

  it('refuses a document nested too deeply, before the server refuses the whole batch', () => {
    expect(read(nested(MAX_NESTING))).toMatch(/^\{"a"/);
    expect(read(nested(MAX_NESTING + 1))).toBe('! It is nested deeper than 180 levels, the limit.');
    expect(read('['.repeat(5_000_000))).toContain('The value is nested too deeply');
  });

  it('takes away the apostrophe of an export only when asked to', () => {
    const layout = (isUnguarding: boolean): MongoFileLayout => ({
      kind: 'csv',
      delimiter: ',',
      hasHeader: false,
      columns: ['a', 'b', 'c'].map(name => ({ name, type: 'string' })),
      emptyCells: 'omit',
      isUnguarding
    });
    const text = "'=1+1,'-5 degrees,'tis";
    expect(read(text, layout(true))).toBe('{"a":"=1+1","b":"-5 degrees","c":"\'tis"}');
    expect(read(text, layout(false))).toContain('"a":"\'=1+1"');
  });

  it('refuses text that UTF-8 cannot hold and names with a zero byte', () => {
    expect(read('{"a":"\\ud83d"}')).toContain('half a character');
    expect(read('{"a":"\\ud83d\\ude00"}')).toBe('{"a":"😀"}');
    expect(read('{"a\\u0000b":1}')).toContain('zero byte');
  });

  it('refuses the BSON types that can no longer be written', () => {
    expect(read('{"a":{"$undefined":true}}')).toContain('old BSON type undefined');
  });

  it('refuses a document over 16 MB, and reads one just under it', () => {
    const megabytes = (size: number) => `{"a":"${'x'.repeat(size * 1024 * 1024 - 100)}"}`;
    expect(read(megabytes(17))).toBe('! It is larger than 16 MB, the limit for a document.');
    expect(read(megabytes(16))).toHaveLength(16 * 1024 * 1024 - 92);
  });

  it('passes on what was wrong with the record', () => {
    const problem = 'It holds bytes that are not UTF-8 text.';
    expect(readImportDocument({ line: 2, problem }, LINES)).toEqual({
      ok: false,
      line: 2,
      reason: problem
    });
  });

  it('reads a CSV record with its columns', () => {
    const layout: MongoFileLayout = {
      kind: 'csv',
      delimiter: ';',
      hasHeader: true,
      columns: [
        { name: 'n', type: 'int' },
        { name: 'j', type: 'json' }
      ],
      emptyCells: 'omit',
      isUnguarding: false
    };
    expect(read('1;"{""b"":1,""b"":2}"', layout)).toBe('! It has the field "b" twice.');
    expect(read('1;', layout)).toBe('{"n":{"$numberInt":"1"}}');
  });
});
