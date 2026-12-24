import { describe, expect, it } from 'vitest';
import { pipelineCode, type PipelineLanguage } from './pipelineCode';
import { readStageBody } from './pipelineStages';

function code(language: PipelineLanguage, text: string): string {
  const read = readStageBody(text);
  if (!read.ok || read.value.kind !== 'array') throw new Error(`no pipeline: ${text}`);
  return pipelineCode(language, {
    database: 'shop',
    collection: 'my "orders"',
    text,
    pipeline: read.value
  });
}

const EVERY_TYPE = `[{ $match: {
  id: ObjectId("507f1f77bcf86cd799439011"), at: ISODate("2026-01-02T03:04:05.678Z"), n: NumberLong("9007199254740993"),
  d: NumberDecimal("1.10"), whole: Double(5), f: 1.5, i: 7, t: true, none: null, re: /^a"b/i, "a.b": MinKey()
} }]`;

describe('pipelineCode', () => {
  it('gives mongosh the text itself, comments included', () => {
    const text = '[\\n  // all\\n  { $match: {} }\\n]'.replaceAll('\\n', '\n');
    expect(code('mongosh', text)).toBe(`db.getCollection("my \\"orders\\"").aggregate(${text});`);
  });

  it('writes Node code that keeps every type', () => {
    const written = code('node', EVERY_TYPE);
    expect(written).toContain('.collection("my \\"orders\\"")');
    for (const part of [
      'new ObjectId("507f1f77bcf86cd799439011")',
      'new Date("2026-01-02T03:04:05.678Z")',
      'Long.fromString("9007199254740993")',
      'Decimal128.fromString("1.10")',
      'f: 1.5',
      'i: 7',
      't: true',
      'none: null',
      'new BSONRegExp("^a\\"b", "i")',
      '"a.b": new MinKey()'
    ]) {
      expect(written).toContain(part);
    }
    expect(written).toMatch(/whole: new Double\(5(\.0)?\)/);
    expect(written).toMatch(/^import \{ MongoClient, .*ObjectId.* \} from 'mongodb';/);
    expect(code('node', '[{ $limit: 5 }]')).toMatch(/^import \{ MongoClient \} from 'mongodb';/);
  });

  it('writes Python code that keeps every type', () => {
    const written = code('python', EVERY_TYPE);
    for (const part of [
      'from bson import ObjectId',
      'from bson.int64 import Int64',
      '"id": ObjectId("507f1f77bcf86cd799439011")',
      `"at": DatetimeMS(${Date.parse('2026-01-02T03:04:05.678Z')})`,
      'Int64(9007199254740993)',
      'Decimal128("1.10")',
      '"whole": 5.0',
      '"t": True',
      '"none": None',
      'Regex("^a\\"b", "i")',
      'client["shop"]["my \\"orders\\""]'
    ]) {
      expect(written).toContain(part);
    }
  });

  it('keeps the order of keys that JavaScript would move', () => {
    const written = code('node', '[{ $sort: { b: 1, "2": 1 } }]');
    expect(written).toContain('$sort: new Map([["b", 1], ["2", 1]])');
  });
});
