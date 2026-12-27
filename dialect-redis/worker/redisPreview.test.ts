import { describe, expect, it } from 'vitest';
import { previewLine, previewRead } from './redisPreview';

const KEY = Buffer.from('k');
const buf = (text: string) => Buffer.from(text);
const known = (type: string, length: number, memoryBytes: number | null, encoding = 'listpack') =>
  previewRead(KEY, { type, length, memoryBytes, encoding });
const command = (read: ReturnType<typeof previewRead>) => read?.command.map(String);

describe('previewRead', () => {
  it('reads only the start of a string, whatever its size', () => {
    const read = known('string', 50_000_000, 50_000_100);
    expect(command(read)).toEqual(['GETRANGE', 'k', '0', '799']);
    expect(read?.toText(buf('hello'))).toBe('hello');
  });

  it('shows pairs of a hash and a sorted set, values only of a list, and that there is more', () => {
    const hash = known('hash', 2, 100);
    expect(hash?.toText([buf('0'), [buf('a'), buf('1'), buf('b'), buf('2')]])).toBe('a: 1, b: 2');
    const zset = known('zset', 9, 100);
    expect(zset?.toText([buf('m'), buf('1.5')])).toBe('m: 1.5, …');
    const list = known('list', 2, 100);
    expect(command(list)).toEqual(['LRANGE', 'k', '0', '4']);
    expect(list?.toText([buf('x'), buf('y')])).toBe('x, y');
  });

  it('says that there is more when a scan gives only some of the entries, or none', () => {
    const hash = known('hash', 4, 100, 'hashtable');
    expect(hash?.toText([buf('8'), [buf('a'), buf('1')]])).toBe('a: 1, …');
    expect(hash?.toText([buf('8'), []])).toBe('…');
  });

  it('shows the newest entry of a stream', () => {
    const read = known('stream', 3, 300);
    expect(read?.toText([[buf('5-0'), [buf('f'), buf('v')]]])).toBe('5-0 f: v');
    expect(read?.toText([])).toBe('');
  });

  it('reads no entries that are large on average, and no large JSON document', () => {
    expect(known('list', 10, 10 * 5000)).toBeNull();
    expect(known('list', 10, null)).toBeNull();
    expect(command(known('ReJSON-RL', 0, 1000))).toEqual(['JSON.GET', 'k']);
    expect(known('ReJSON-RL', 0, 20_000)).toBeNull();
    expect(known('ReJSON-RL', 0, null)).toBeNull();
    expect(known('TSDB-TYPE', 0, 10)).toBeNull();
  });

  it('does not scan a large hash or set that is stored compactly, which gives all of it', () => {
    expect(known('hash', 500, 500 * 2000)).toBeNull();
    expect(known('set', 500, 500 * 2000, 'intset')).toBeNull();
    expect(known('hash', 500, 500 * 2000, 'hashtable')).not.toBeNull();
  });
});

describe('previewLine', () => {
  it('gives one line, cut to its length', () => {
    expect(previewLine('{\n  "a": 1\n}')).toBe('{ "a": 1 }');
    expect(previewLine('x'.repeat(300))).toBe(`${'x'.repeat(200)}…`);
  });
});
