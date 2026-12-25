import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DialectJobContext } from '@host/shared/dialects';
import type {
  MongoExportFormat,
  MongoImportBatchRequest,
  MongoImportBatchResult,
  MongoImportRequest
} from '@ext/dialect-mongodb/shared/transfer/ops';
import { mongoJobs } from './index';

const MEGABYTE = 1024 * 1024;

let folder: string;
let filePath: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mongo-jobs-'));
  filePath = join(folder, 'file.json');
});
afterEach(() => rm(folder, { recursive: true, force: true }));

type AnyOp = (req: never, options?: { signal?: AbortSignal }) => unknown;

function context(ops: Record<string, AnyOp>, signal = new AbortController().signal) {
  const onProgress = vi.fn();
  const callOp = async (name: string, req: unknown, options?: { signal?: AbortSignal }) =>
    ops[name]?.(req as never, options);
  const ctx = { callOp, signal, onProgress } as unknown as DialectJobContext<never>;
  return { ctx, onProgress };
}

// ── Export ──

describe('the export job', () => {
  const request = (format: MongoExportFormat) => ({
    database: 'shop',
    collection: 'orders',
    source: { kind: 'find' } as const,
    format,
    filePath
  });
  const lines = () => request({ kind: 'lines', isRelaxed: false });

  /** An open export that gives these batches, then fails or ends. */
  function exportOps(batches: (readonly string[])[], failure?: Error) {
    const closed = vi.fn();
    let next = 0;
    return {
      closed,
      ops: {
        'mongo.exportOpen': () => ({ exportId: 'e1' }),
        'mongo.exportNext': () => {
          const documentEjsons = batches[next++];
          if (!documentEjsons && failure) throw failure;
          return { documentEjsons, isLast: next === batches.length && !failure };
        },
        'mongo.exportClose': closed
      }
    };
  }

  it('writes nothing but the brackets for an empty array, and an empty file for no lines', async () => {
    await mongoJobs['mongo.export'].run(
      request({ kind: 'array', isRelaxed: false }),
      context(exportOps([[]]).ops).ctx
    );
    expect(await readFile(filePath, 'utf8')).toBe('[\n]\n');
    await mongoJobs['mongo.export'].run(lines(), context(exportOps([[]]).ops).ctx);
    expect(await readFile(filePath, 'utf8')).toBe('');
  });

  it('counts what it wrote, says so on the way and closes the export', async () => {
    const { ops, closed } = exportOps([['{"a":"é"}'], ['{}']]);
    const { ctx, onProgress } = context(ops);
    const result = await mongoJobs['mongo.export'].run(lines(), ctx);
    expect(result).toEqual({ outcome: 'finished', documents: 2, bytes: 14 });
    expect(await readFile(filePath, 'utf8')).toBe('{"a":"é"}\n{}\n');
    expect(onProgress).toHaveBeenCalledWith({ documents: 1, bytes: 11 });
    expect(closed).toHaveBeenCalledWith({ exportId: 'e1' }, undefined);
  });

  it('leaves the older file as it was and no other when it fails', async () => {
    await writeFile(filePath, 'older');
    const { ops, closed } = exportOps([['{}']], new Error('connection lost'));
    const result = await mongoJobs['mongo.export'].run(lines(), context(ops).ctx);
    expect(result).toMatchObject({ outcome: 'failed', message: 'connection lost', documents: 1 });
    expect(await readdir(folder)).toEqual(['file.json']);
    expect(await readFile(filePath, 'utf8')).toBe('older');
    expect(closed).toHaveBeenCalled();
  });

  it('says that a folder has the name, and not which call failed', async () => {
    await mkdir(filePath);
    const result = await mongoJobs['mongo.export'].run(
      lines(),
      context(exportOps([['{}']]).ops).ctx
    );
    expect(result).toMatchObject({
      outcome: 'failed',
      message: 'A folder has this name. Choose another name for the file.'
    });
    expect(await readdir(folder)).toEqual(['file.json']);
  });

  it('leaves no file when it is stopped', async () => {
    const stop = new AbortController();
    const { ops } = exportOps([['{}'], ['{}']]);
    const { ctx } = context(
      {
        ...ops,
        'mongo.exportNext': () => {
          stop.abort();
          throw new Error('Canceled.');
        }
      },
      stop.signal
    );
    expect(await mongoJobs['mongo.export'].run(lines(), ctx)).toMatchObject({ outcome: 'stopped' });
    expect(await readdir(folder)).toEqual([]);
  });

  it('warns when field names had to be escaped, not when a text only looks like it', async () => {
    const escaped = '{"a":{"$darangObject":[["$oid",{"$numberInt":"1"}]]}}';
    const text = JSON.stringify({ a: '{"$darangObject"' });
    const { ctx } = context(exportOps([[escaped, text]]).ops);
    const { warnings } = await mongoJobs['mongo.export'].run(lines(), ctx);
    expect(warnings).toEqual([expect.stringMatching(/^1 document has field/)]);
  });

  it('writes a lone empty cell so that its line is not blank', async () => {
    const format = { kind: 'csv', fields: ['a'], delimiter: ',', hasHeader: false } as const;
    await mongoJobs['mongo.export'].run(
      request(format),
      context(exportOps([['{}', '{"a":"x"}']]).ops).ctx
    );
    expect(await readFile(filePath, 'utf8')).toBe('""\r\nx\r\n');
  });
});

// ── Import ──

describe('the import job', () => {
  const request: MongoImportRequest = {
    database: 'shop',
    collection: 'orders',
    filePath: '',
    layout: { kind: 'lines' },
    existingIds: 'report',
    isNewCollection: true
  };
  type Send = (
    req: MongoImportBatchRequest,
    options: { signal: AbortSignal }
  ) => MongoImportBatchResult | Promise<MongoImportBatchResult>;
  const writesAll: Send = ({ documentEjsons }) => ({
    written: documentEjsons.length,
    skipped: 0,
    problems: []
  });

  async function run(
    content: string | Uint8Array,
    {
      layout = request.layout,
      send = writesAll,
      signal
    }: { layout?: MongoImportRequest['layout']; send?: Send; signal?: AbortSignal } = {}
  ) {
    await writeFile(filePath, content);
    const { ctx } = context({ 'mongo.importBatch': send as AnyOp }, signal);
    return mongoJobs['mongo.import'].run({ ...request, filePath, layout }, ctx);
  }

  it('says that a file is empty', async () => {
    for (const content of ['', '\n \n', new Uint8Array([0xef, 0xbb, 0xbf])]) {
      expect(await run(content)).toMatchObject({
        outcome: 'failed',
        message: 'The file is empty.',
        written: 0
      });
    }
    expect(await run('[]', { layout: { kind: 'array' } })).toMatchObject({
      outcome: 'finished',
      warnings: ['The array has no documents. The collection was not created.']
    });
  });

  it('says that a file is gone, without the words of the system', async () => {
    const { ctx } = context({});
    const gone = mongoJobs['mongo.import'].run(
      { ...request, filePath: join(folder, 'gone.json') },
      ctx
    );
    await expect(gone).rejects.toThrow('The file, or the folder it was in, is no longer there.');
  });

  it('tells rejected documents of one line apart', async () => {
    const { rejections } = await run('[{"a":1},5,{"a":2},6]', { layout: { kind: 'array' } });
    expect(rejections.map(({ line, place }) => [line, place])).toEqual([
      [1, 2],
      [1, 4]
    ]);
  });

  it('reads documents over several lines, and goes on after one that is wrong', async () => {
    const sent: string[] = [];
    const { rejections, written } = await run(
      '{\n  "a": 1\n}\n{\n  "a": x\n}\nnonsense {\n{ "a": { "b": "}" } } {"a":3}\n',
      {
        layout: { kind: 'objects' },
        send: (batch, options) => {
          sent.push(...batch.documentEjsons);
          return writesAll(batch, options);
        }
      }
    );
    expect(written).toBe(3);
    expect(sent[1]).toBe('{"a":{"b":"}"}}');
    expect(rejections).toEqual([
      { line: 4, reason: 'Expected a JSON value (line 5, character 8).' },
      { line: 7, reason: 'A document in { } is expected here.' }
    ]);
  });

  it('writes what comes before a document that never ends', async () => {
    expect(await run('{\n"a":1\n}\n{\n"b": [1\n', { layout: { kind: 'objects' } })).toMatchObject({
      outcome: 'failed',
      written: 1,
      message: expect.stringContaining('inside the document that starts at line 4')
    });
  });

  it('writes what an array without an end holds before it breaks off, and says so', async () => {
    expect(await run('[{"a":1},{"a":2},\n{"a":', { layout: { kind: 'array' } })).toMatchObject({
      outcome: 'failed',
      message: 'The array has no end: the file stops inside the document that starts at line 2.',
      written: 2
    });
  });

  it('goes on after broken UTF-8, a duplicated key, deep nesting and a line that is no document', async () => {
    const content = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('{"ok":1}\r\n{"a":"'),
      Buffer.from([0xff]),
      Buffer.from(`"}\r\n{"a":1,"a":2}\r\n${'{"a":'.repeat(300)}1${'}'.repeat(300)}\r\n`),
      Buffer.from('true\r\n{"ok":2}')
    ]);
    const { rejections, ...result } = await run(content);
    expect(result).toMatchObject({ outcome: 'finished', written: 2, rejected: 4 });
    expect(rejections).toEqual([
      { line: 2, reason: 'It holds bytes that are not UTF-8 text.' },
      { line: 3, reason: 'It has the field "a" twice.' },
      { line: 4, reason: 'It is nested deeper than 180 levels, the limit.' },
      { line: 5, reason: 'A document in { } is expected here (character 1).' }
    ]);
  });

  it('lists what the server rejected and what the file has wrong in the order of the lines', async () => {
    const send: Send = async () => ({
      written: 0,
      skipped: 0,
      problems: [{ at: 0, kind: 'rejected', message: 'no' }]
    });
    const { rejections } = await run('{}\nnonsense\n', { send });
    expect(rejections.map(({ line }) => line)).toEqual([1, 2]);
  });

  it('takes a line of nearly 16 MB and refuses a longer document', async () => {
    const line = (size: number) => `{"a":"${'x'.repeat(size - 100)}"}\n`;
    const sizes: number[] = [];
    const { rejections, written } = await run(
      `{}\n${line(16 * MEGABYTE)}{}\n${line(17 * MEGABYTE)}{}\n`,
      {
        send: (req, options) => {
          sizes.push(req.documentEjsons.length);
          return writesAll(req, options);
        }
      }
    );
    expect(written).toBe(4);
    expect(rejections).toEqual([
      { line: 4, reason: 'It is larger than 16 MB, the limit for a document.' }
    ]);
    // The large one is sent alone.
    expect(sizes).toEqual([1, 1, 2]);
  });

  it('ends at a batch the server did not confirm, and counts it neither as written nor as rejected', async () => {
    let batches = 0;
    const send: Send = (req, options) => {
      if (++batches === 1) return writesAll(req, options);
      throw new Error('Background database process terminated unexpectedly.');
    };
    expect(await run('{}\n'.repeat(3_500), { send })).toMatchObject({
      outcome: 'failed',
      written: 1_000,
      rejected: 0,
      unconfirmed: 1_000,
      unconfirmedLines: { from: 1_001, to: 2_000 }
    });
    expect(batches).toBe(2);
  });

  it('tells apart the documents of one batch', async () => {
    const send: Send = () => ({
      written: 1,
      skipped: 1,
      problems: [
        { at: 0, kind: 'rejected', message: 'no' },
        { at: 3, kind: 'unconfirmed', message: 'who knows' }
      ]
    });
    expect(await run('{}\n\n{}\n{}\n{}\n', { send })).toMatchObject({
      outcome: 'failed',
      message: 'who knows',
      written: 1,
      skipped: 1,
      rejections: [{ line: 1, reason: 'no' }],
      unconfirmed: 1,
      unconfirmedLines: { from: 5, to: 5 }
    });
  });

  it('counts a batch that ends soon after Stop, and no other is sent', async () => {
    const stop = new AbortController();
    const send = vi.fn<Send>(async (req, options) => {
      stop.abort();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(options.signal.aborted).toBe(false);
      return writesAll(req, options);
    });
    expect(await run('{}\n'.repeat(2_500), { send, signal: stop.signal })).toMatchObject({
      outcome: 'stopped',
      written: 1_000,
      unconfirmed: 0
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('ends a batch on the server when it goes on after Stop, and reports it as unconfirmed', async () => {
    const stop = new AbortController();
    const send: Send = (_req, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Canceled.')));
        stop.abort();
      });
    expect(await run('{}\n'.repeat(10), { send, signal: stop.signal })).toMatchObject({
      outcome: 'stopped',
      written: 0,
      unconfirmed: 10,
      unconfirmedLines: { from: 1, to: 10 }
    });
  });

  it('warns of empty timestamps, which the server fills in', async () => {
    const { warnings } = await run('{"t":{"$timestamp":{"t":0,"i":0}}}\n{}\n');
    expect(warnings).toEqual([
      '1 document has an empty timestamp, which the server replaces with the current time.'
    ]);
  });

  it('leaves out the header of a CSV file and refuses names that make no document', async () => {
    const layout = (name: string) =>
      ({
        kind: 'csv',
        delimiter: ',',
        hasHeader: true,
        columns: [
          { name: 'a', type: 'int' },
          { name, type: 'string' }
        ],
        emptyCells: 'omit',
        isUnguarding: false
      }) as const;
    const { rejections, written } = await run('a,b\r\n1,x\r\n2\r\nz,y\r\n', {
      layout: layout('b')
    });
    expect(written).toBe(1);
    expect(rejections).toEqual([
      { line: 3, reason: 'It has 1 cell instead of 2.' },
      { line: 4, reason: '"a" should be a whole number of 32 bits, not "z".' }
    ]);
    await expect(run('a,a\n1,2\n', { layout: layout('a') })).rejects.toThrow('Two columns');
  });
});

// ── Preview ──

describe('the preview job', () => {
  const preview = async (content: string | Uint8Array, options = {}) => {
    await writeFile(filePath, content);
    return mongoJobs['mongo.importPreview'].run({ filePath, ...options });
  };

  it('finds the format, the documents and the types of their fields', async () => {
    const lines = await preview('{"a":1,"b":{"c":"x"}}\r\n{"a":2.5}\r\nbad');
    expect(lines).toMatchObject({
      format: 'lines',
      records: [
        { line: 1, text: '{ a: 1, b: { c: "x" } }' },
        { line: 2, text: '{ a: 2.5 }' },
        { line: 3, problem: 'Expected a JSON value (character 1).' }
      ]
    });
    expect(lines.fields.map(({ path }) => path)).toEqual(['a', 'b', 'b.c']);
    expect(lines.fields[0].types).toMatch(/\(1\), .*\(1\)/);
    expect((await preview('\ufeff [ {"a":1} ]')).format).toBe('array');
  });

  it('knows documents over several lines from one on each line', async () => {
    const formatOf = async (content: string) => (await preview(content)).format;
    const pretty = await preview('{\n  "_id": 1,\n  "n": 5\n}\n{\n  "_id": 2\n}\n');
    expect(pretty).toMatchObject({
      format: 'objects',
      records: [
        { line: 1, text: '{ _id: 1, n: 5 }' },
        { line: 5, text: '{ _id: 2 }' }
      ]
    });
    expect(await formatOf('{ "a": "}",\r\n"b": 1 }')).toBe('objects');
    expect(await formatOf('{"a":1}\n{"a":2}')).toBe('lines');
    // The first line breaks off; the others are documents of their own.
    expect(await formatOf('{"a":\n{"a":2}\n{"a":3}')).toBe('lines');
    expect(await formatOf('{"a":1}')).toBe('lines');
  });

  it('takes no picture and no archive for a CSV file', async () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13];
    await expect(preview(new Uint8Array(png))).rejects.toThrow('This is not a text file.');
    await expect(preview(new Uint8Array([0x1f, 0x8b, 8, 0, 1]))).rejects.toThrow('compressed');
  });

  it('finds the apostrophes an export puts in front of formulas', async () => {
    expect((await preview("a,b\n1,'=1+1\n")).csv?.hasGuards).toBe(true);
    expect((await preview("a,b\n1,'tis\n")).csv?.hasGuards).toBe(false);
  });

  it('reads a CSV file with the delimiter and header the user chose', async () => {
    const found = await preview('id;name\n1;"a;b"\n2;c');
    expect(found).toMatchObject({
      format: 'csv',
      csv: {
        delimiter: ';',
        hasHeader: true,
        columns: [
          { name: 'id', type: 'int' },
          { name: 'name', type: 'string' }
        ],
        rows: [
          ['1', 'a;b'],
          ['2', 'c']
        ]
      }
    });
    const changed = await preview('1,2\n3,4', { hasHeader: false, delimiter: ',' });
    expect(changed.csv?.columns.map(({ name }) => name)).toEqual(['field1', 'field2']);
    expect(changed.csv?.rows).toHaveLength(2);
  });

  it('says what is wrong with a file that is empty, breaks off or is UTF-16', async () => {
    expect((await preview('')).problem).toBe('The file is empty.');
    expect(await preview('[{"a":1},{"b":')).toMatchObject({
      records: [{ line: 1 }],
      problem: expect.stringContaining('The array has no end')
    });
    await expect(preview(new Uint8Array([0xff, 0xfe, 0x5b, 0]))).rejects.toThrow('UTF-16');
    await expect(mongoJobs['mongo.importPreview'].run({ filePath: folder })).rejects.toThrow();
  });

  it('shows a first document that is longer than what it reads at once', async () => {
    const { records } = await preview(`{"a":"${'x'.repeat(3 * MEGABYTE)}"}\n{"b":1}\n`);
    expect(records).toHaveLength(2);
    expect('text' in records[0] && records[0].text.length).toBeLessThan(2_100);
  });

  it('does not read a long file to its end', async () => {
    const line = `{"a":"${'x'.repeat(1_000)}"}\n`;
    // The end is broken, which it does not get to see.
    const { records, problem } = await preview(`[${line},${`${line},`.repeat(3_000)}{"a":`);
    expect(records).toHaveLength(20);
    expect(problem).toBeUndefined();
  });
});
