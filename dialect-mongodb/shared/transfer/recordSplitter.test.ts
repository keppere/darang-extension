import { describe, expect, it } from 'vitest';
import { createRecordSplitter, type FileRecord, type FileShape } from './recordSplitter';

const LINES: FileShape = { kind: 'lines' };
const ARRAY: FileShape = { kind: 'array' };
const CSV: FileShape = { kind: 'csv', delimiter: ',' };

const encode = (text: string) => new TextEncoder().encode(text);

function split(
  shape: FileShape,
  file: string | Uint8Array,
  { chunkSize = 7, maxBytes }: { chunkSize?: number; maxBytes?: number } = {}
): FileRecord[] {
  const bytes = typeof file === 'string' ? encode(file) : file;
  const splitter = createRecordSplitter(shape, maxBytes);
  const records: FileRecord[] = [];
  // One buffer for every chunk, as the reader of the file uses it.
  const buffer = new Uint8Array(chunkSize);
  for (let at = 0; at < bytes.length; at += chunkSize) {
    const chunk = bytes.subarray(at, at + chunkSize);
    buffer.set(chunk);
    records.push(...splitter.push(buffer.subarray(0, chunk.length)));
  }
  return [...records, ...splitter.end()];
}

const texts = (records: readonly FileRecord[]) =>
  records.map(record => ('text' in record ? record.text : `! ${record.problem}`));

describe('every shape', () => {
  const files: [FileShape, string][] = [
    [LINES, '{"a":"é𝄞"}\n{"b":2}\r\n\n{"c":3}'],
    [ARRAY, ' [ {"a":"é]𝄞\\"["} ,\n[1,[2]],"x,y"\n]\n '],
    [CSV, 'a,b\r\n"x\n""y"",z",é𝄞\n,\n1,2']
  ];

  it.each(files)('gives the same records whatever the size of the chunks: %o', (shape, file) => {
    const whole = split(shape, file, { chunkSize: 1_000 });
    expect(whole.length).toBeGreaterThan(2);
    for (let chunkSize = 1; chunkSize < 9; chunkSize++) {
      expect(split(shape, file, { chunkSize })).toEqual(whole);
    }
  });

  it.each(files)('drops a byte order mark: %o', (shape, file) => {
    const marked = new Uint8Array([0xef, 0xbb, 0xbf, ...encode(file)]);
    for (const chunkSize of [1, 2, 100]) {
      expect(split(shape, marked, { chunkSize })).toEqual(split(shape, file));
    }
  });

  it.each([LINES, ARRAY, CSV])('says that a file is UTF-16: %o', shape => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00]);
    expect(() => split(shape, utf16)).toThrow('The file is UTF-16 text. Save it as UTF-8');
  });

  it('reports broken UTF-8 in one record and reads the ones after it', () => {
    const broken = new Uint8Array([...encode('{"a":"'), 0xc3, 0x28, ...encode('"}\n{"b":1}')]);
    expect(split(LINES, broken)).toEqual([
      { line: 1, problem: 'It holds bytes that are not UTF-8 text.' },
      { line: 2, text: '{"b":1}' }
    ]);
  });

  it('gives up on a record that is too long, not on the file', () => {
    const long = `"${'x'.repeat(50)}"`;
    const maxBytes = 20;
    const shapes: [FileShape, string][] = [
      [LINES, `1\n${long}\n2`],
      [ARRAY, `[1,\n${long},\n2]`],
      [CSV, `1\n${long}\n2`]
    ];
    for (const [shape, file] of shapes) {
      const [first, second, third] = split(shape, file, { maxBytes });
      expect([first, third]).toEqual([
        { line: 1, text: '1' },
        { line: 3, text: '2' }
      ]);
      expect(second).toMatchObject({ line: 2, problem: expect.stringContaining('longer than') });
    }
  });
});

describe('lines', () => {
  it('numbers them, without the empty ones and without Windows line ends', () => {
    expect(split(LINES, '{"a":1}\r\n\r\n  \n{"b":2}\r\n')).toEqual([
      { line: 1, text: '{"a":1}\r' },
      { line: 4, text: '{"b":2}\r' }
    ]);
  });

  it('has none in an empty file', () => {
    expect(split(LINES, '')).toEqual([]);
    expect(split(LINES, ' \n\n')).toEqual([]);
  });
});

describe('array', () => {
  it('gives each item with the line it starts at', () => {
    expect(split(ARRAY, '[\n  {"a": [1, 2]},\n\n  {\n    "b": "]"\n  }\n]\n')).toEqual([
      { line: 2, text: '{"a": [1, 2]}' },
      { line: 4, text: '{\n    "b": "]"\n  }\n' }
    ]);
  });

  it('may be empty', () => {
    expect(split(ARRAY, ' [ \n ] ')).toEqual([]);
  });

  it('says where it breaks off when it has no end, after the documents before that', () => {
    const splitter = createRecordSplitter(ARRAY);
    expect(texts(splitter.push(encode('[{"a":1},\n{"b":"')))).toEqual(['{"a":1}']);
    expect(() => splitter.end()).toThrow(
      'The array has no end: the file stops inside the document that starts at line 2.'
    );
    expect(() => split(ARRAY, '[{"a":1},')).toThrow('the file stops after its last document');
  });

  it('keeps the documents before the text that should not be there', () => {
    const splitter = createRecordSplitter(ARRAY);
    expect(texts(splitter.push(encode('[1,2]\n[3]')))).toEqual(['1', '2']);
    expect(() => splitter.end()).toThrow('more text after the end of the array, at line 2');
  });

  it('refuses a file that is no array, and one that is empty', () => {
    expect(() => split(ARRAY, '{"a":1}')).toThrow('The array must start with [');
    expect(() => split(ARRAY, '')).toThrow('There is no array in this file.');
  });

  it('reports a comma with nothing next to it', () => {
    const missing = '! A document is missing next to a comma.';
    expect(texts(split(ARRAY, '[1,,2,]'))).toEqual(['1', missing, '2', missing]);
  });
});

describe('csv', () => {
  it('keeps a quoted line break in its record, and numbers the record after it', () => {
    expect(split(CSV, 'a,"b\r\nc"\r\nd,e\r\n')).toEqual([
      { line: 1, text: 'a,"b\r\nc"' },
      { line: 3, text: 'd,e' }
    ]);
  });

  it('takes a quote inside an unquoted cell as text', () => {
    expect(texts(split(CSV, '5" pipe,a""b\nnext,1'))).toEqual(['5" pipe,a""b', 'next,1']);
  });

  it('says where a quote that is never closed starts', () => {
    expect(() => split(CSV, 'a,b\nc,"d\ne,f\n')).toThrow(
      'The quoted text that starts at line 2 has no closing quote.'
    );
  });
});
