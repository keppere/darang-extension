import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { CODE_TARGETS, generateCode } from './index';

const sample: HttpRequestTemplate = {
  method: 'POST',
  url: 'https://api.example.com/items',
  params: [{ id: 'p1', name: 'v', value: '{{apiVersion}}' }],
  headers: [{ id: 'h1', name: 'X-Custom', value: 'ok' }],
  body: { kind: 'json', text: '{"id":"{{id}}"}' },
  auth: { kind: 'bearer', token: '{{token}}' },
  settings: { timeoutMs: 2500, followRedirects: true }
};

describe('generateCode', () => {
  it('exposes the five target descriptors with matching editor language ids', () => {
    expect(CODE_TARGETS.map(t => [t.id, t.language])).toEqual([
      ['javascript', 'javascript'],
      ['python', 'python'],
      ['go', 'go'],
      ['java', 'java'],
      ['csharp', 'csharp']
    ]);
  });

  it('generates code for every target while keeping {{references}} verbatim', () => {
    for (const target of CODE_TARGETS) {
      const result = generateCode(target.id, sample);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.code).toContain('{{apiVersion}}');
      expect(result.code).toContain('{{id}}');
      expect(result.code).toContain('{{token}}');
      expect(result.notes).toEqual([]);
    }
  });

  it('says that the scripts of the request are not in it', () => {
    for (const { id } of CODE_TARGETS) {
      expect(generateCode(id, sample, { before: { text: 'sign()' } })).toMatchObject({
        notes: [{ kind: 'scripts-not-run' }]
      });
      expect(generateCode(id, sample, { after: { text: ' ' } })).toMatchObject({ notes: [] });
    }
  });

  it('encodes a sign-in as UTF-8 when a variable in it can hold any text', () => {
    const encodings = {
      javascript: 'new TextEncoder().encode("ada:{{pass}}")',
      python: 'auth=("ada", "{{pass}}".encode("utf-8"))',
      // It takes the bytes of its texts, which are UTF-8.
      go: 'req.SetBasicAuth("ada", "{{pass}}")',
      java: '"ada:{{pass}}".getBytes(StandardCharsets.UTF_8)',
      csharp: 'Encoding.UTF8.GetBytes("ada:{{pass}}")'
    };
    const auth = { kind: 'basic', username: 'ada', password: '{{pass}}' } as const;
    for (const { id } of CODE_TARGETS) {
      const result = generateCode(id, { ...sample, auth });
      expect(result.ok && result.code).toContain(encodings[id]);
    }
  });

  it('returns ok: false instead of throwing for invalid inputs across every target', () => {
    const bad: HttpRequestTemplate = {
      method: 'GET',
      url: 'https://api.example.com',
      params: [],
      headers: [{ id: 'h1', name: 'X-Bad', value: 'line1\r\nInject: 1' }]
    };
    for (const target of CODE_TARGETS) {
      expect(generateCode(target.id, bad).ok).toBe(false);
    }
  });
});
