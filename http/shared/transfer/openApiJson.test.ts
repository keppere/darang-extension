import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import { parseTemplate } from '@ext/http/shared/variables';
import { MAX_BODY_BYTES, MAX_BODY_VALUES, serializeBoundedJson } from './openApiJson';
import { RawNumber } from './openApiSniff';

describe('serializeBoundedJson', () => {
  it('preserves RawNumber tokens and escapes template braces while staying valid JSON', () => {
    const json = serializeBoundedJson({
      id: new RawNumber('9007199254740993', 9007199254740992),
      version: new RawNumber('1.10', 1.1),
      greeting: 'Hello {{apiToken}}',
      password: 'my-{{x}}-pass'
    });

    expect(json).toContain('9007199254740993');
    expect(json).toContain('1.10');
    expect(parseTemplate(json).every(p => p.kind === 'text')).toBe(true);
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.greeting).toBe('Hello {{apiToken}}');
    expect(parsed.password).toBe('my-{ {x}}-pass');
  });

  it('caps output at 200 KB and 2,000 values while keeping JSON valid', () => {
    const hugeString = '😀'.repeat(100_000);
    const boundedStr = serializeBoundedJson({ text: hugeString });
    expect(utf8ByteLength(boundedStr)).toBeLessThanOrEqual(MAX_BODY_BYTES);
    expect(() => JSON.parse(boundedStr)).not.toThrow();

    const manyItems = Array.from({ length: 5_000 }, (_, i) => i);
    const boundedArr = serializeBoundedJson(manyItems);
    const parsedArr = JSON.parse(boundedArr) as unknown[];
    expect(parsedArr.length).toBeLessThan(MAX_BODY_VALUES);
    expect(utf8ByteLength(boundedArr)).toBeLessThanOrEqual(MAX_BODY_BYTES);
  });

  it('closes objects instead of truncating keys, bounds RawNumber, and reserves exact closing indentation at depth 64', () => {
    const longKey = 'k'.repeat(300);
    const obj = { [longKey]: 1, ok: 2 };
    const tight = serializeBoundedJson(obj, 120);
    expect(utf8ByteLength(tight)).toBeLessThanOrEqual(120);
    expect(JSON.parse(tight)).toEqual({});

    const bigRaw = new RawNumber('9'.repeat(500), Number.POSITIVE_INFINITY);
    const rawBounded = serializeBoundedJson({ n: bigRaw }, 100);
    expect(utf8ByteLength(rawBounded)).toBeLessThanOrEqual(100);
    expect(JSON.parse(rawBounded)).toEqual({ n: null });

    let deep: unknown = 'x'.repeat(200_000);
    for (let i = 0; i < 64; i++) deep = { a: deep };
    const deepJson = serializeBoundedJson(deep, MAX_BODY_BYTES);
    expect(utf8ByteLength(deepJson)).toBeLessThanOrEqual(MAX_BODY_BYTES);
    expect(() => JSON.parse(deepJson)).not.toThrow();
  });
});
