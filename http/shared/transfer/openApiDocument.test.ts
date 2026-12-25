import { describe, expect, it, vi } from 'vitest';
import { MAX_IMPORT_BYTES, MAX_IMPORT_DEPTH } from './bounds';
import { isRawNumber, parseOpenApiDocument, readOpenApiScalar } from './openApiDocument';

describe('parseOpenApiDocument', () => {
  it('parses JSON and YAML and preserves dates, large integers, and trailing-zero decimals', () => {
    const yamlSrc = [
      'openapi: 3.0.3',
      'info:',
      '  title: Demo',
      '  version: 1.10',
      'exampleDate: 2024-01-01',
      'exampleTimestamp: 2024-01-01T08:30:00Z',
      'bigId: 9007199254740993',
      'smallInt: 42'
    ].join('\n');

    const parsedYaml = parseOpenApiDocument(yamlSrc);
    expect(parsedYaml.ok).toBe(true);
    if (!parsedYaml.ok) return;
    const rec = parsedYaml.value as Record<string, unknown>;
    const info = rec.info as Record<string, unknown>;
    expect(isRawNumber(info.version)).toBe(true);
    expect(readOpenApiScalar(info.version)).toBe('1.10');
    expect(rec.exampleDate).toBe('2024-01-01');
    expect(rec.exampleTimestamp).toBe('2024-01-01T08:30:00Z');
    expect(isRawNumber(rec.bigId)).toBe(true);
    expect(readOpenApiScalar(rec.bigId)).toBe('9007199254740993');
    expect(rec.smallInt).toBe(42);

    const jsonSrc =
      '{"openapi":"3.1.0","version":1.10,"bigId":9007199254740993,"date":"2024-01-01"}';
    const parsedJson = parseOpenApiDocument(jsonSrc);
    expect(parsedJson.ok).toBe(true);
    if (!parsedJson.ok) return;
    const jRec = parsedJson.value as Record<string, unknown>;
    expect(readOpenApiScalar(jRec.version)).toBe('1.10');
    expect(readOpenApiScalar(jRec.bigId)).toBe('9007199254740993');
    expect(jRec.date).toBe('2024-01-01');
  });

  it('refuses oversized inputs, deep nesting, multi-doc YAML, custom tags, and alias bombs without logging', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(parseOpenApiDocument('a'.repeat(MAX_IMPORT_BYTES + 1)).ok).toBe(false);

      const deepJson = `${'{"a":'.repeat(MAX_IMPORT_DEPTH + 5)}1${'}'.repeat(MAX_IMPORT_DEPTH + 5)}`;
      expect(parseOpenApiDocument(deepJson).ok).toBe(false);

      const deepYaml = Array.from(
        { length: MAX_IMPORT_DEPTH + 5 },
        (_, i) => `${' '.repeat(i)}a:`
      ).join('\n');
      expect(parseOpenApiDocument(`${deepYaml}\n${' '.repeat(MAX_IMPORT_DEPTH + 5)}1`).ok).toBe(
        false
      );

      const multiDoc = 'openapi: 3.0.3\n---\nopenapi: 3.0.3\n';
      expect(parseOpenApiDocument(multiDoc).ok).toBe(false);

      const trailingEnd = 'openapi: 3.0.3\n...\n';
      expect(parseOpenApiDocument(trailingEnd).ok).toBe(true);

      expect(parseOpenApiDocument('openapi: !custom 3.0.3\n').ok).toBe(false);
      expect(parseOpenApiDocument('date: !!timestamp 2024-01-01\n').ok).toBe(false);
      expect(parseOpenApiDocument('bin: !!binary R0lGODlh\n').ok).toBe(false);

      const aliasBomb = [
        'a: &a [1, 1]',
        'b: &b [*a, *a]',
        'c: &c [*b, *b]',
        'd: &d [*c, *c]',
        'e: &e [*d, *d]',
        'f: &f [*e, *e]',
        'g: &g [*f, *f]',
        'h: &h [*g, *g]',
        'i: &i [*h, *h]',
        'j: &j [*i, *i]',
        'k: &k [*j, *j]',
        'l: &l [*k, *k]'
      ].join('\n');
      expect(parseOpenApiDocument(aliasBomb).ok).toBe(false);

      const circularAlias = 'a: &a\n  self: *a\n';
      expect(parseOpenApiDocument(circularAlias).ok).toBe(false);

      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('ignores YAML merge keys, tolerates duplicate keys, and strips prototype-polluting keys', () => {
    const mergeYaml = [
      '%YAML 1.1',
      '---',
      'base: &base',
      '  injected: yes',
      'target:',
      '  <<: *base',
      '  name: first',
      '  name: second',
      '__proto__:',
      '  polluted: true',
      'constructor:',
      '  bad: 1'
    ].join('\n');
    const parsed = parseOpenApiDocument(mergeYaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const rec = parsed.value as Record<string, unknown>;
    const target = rec.target as Record<string, unknown>;
    expect(target.injected).toBeUndefined();
    expect(target.name).toBe('second');
    expect((rec.base as Record<string, unknown>).injected).toBe('yes');
    expect(Object.hasOwn(rec, '__proto__')).toBe(false);
    expect(Object.hasOwn(rec, 'constructor')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('strips Unicode-escaped unsafe keys, rejects tagged mapping keys, allows flat anchor reuse, and allows markdown --- in block scalars', () => {
    const escapedJson =
      '{"openapi":"3.0.3","\\u005f\\u005fproto\\u005f\\u005f":{"polluted":true},"\\u0063onstructor":{"bad":1},"proto\\u0074ype":{"x":1}}';
    const parsedEsc = parseOpenApiDocument(escapedJson);
    expect(parsedEsc.ok).toBe(true);
    if (parsedEsc.ok) {
      const rec = parsedEsc.value as Record<string, unknown>;
      expect(Object.hasOwn(rec, '__proto__')).toBe(false);
      expect(Object.hasOwn(rec, 'constructor')).toBe(false);
      expect(Object.hasOwn(rec, 'prototype')).toBe(false);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }

    expect(parseOpenApiDocument('!!binary "YWJj": 1\n').ok).toBe(false);
    expect(parseOpenApiDocument('!!timestamp 2024-01-01: 1\n').ok).toBe(false);

    const anchorReuse = [
      'openapi: "3.0.3"',
      'shared: &common',
      '  type: string',
      'items:',
      ...Array.from({ length: 50 }, (_, i) => `  k${i}: *common`)
    ].join('\n');
    expect(parseOpenApiDocument(anchorReuse).ok).toBe(true);

    const markdownRule = [
      'openapi: "3.0.3"',
      'info:',
      '  title: Docs',
      '  description: |',
      '    First section',
      '    ---',
      '    Second section',
      'paths: {}'
    ].join('\n');
    expect(parseOpenApiDocument(markdownRule).ok).toBe(true);
  });
});
