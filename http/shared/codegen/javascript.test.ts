import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCode } from './index';
import { quoteJs, quoteJsBody } from './javascript';
import { NASTY_STRINGS } from './nastyStrings';

const gen = (request: HttpRequestTemplate): string => {
  const result = generateCode('javascript', request);
  if (!result.ok) throw new Error(result.message);
  return result.code;
};

describe('javascript codegen', () => {
  it('matches the exact full example for POST multi-line JSON', () => {
    const code = gen({
      method: 'POST',
      url: 'https://api.example.com/notes',
      params: [{ id: 'p1', name: 'v', value: '1' }],
      headers: [{ id: 'h1', name: 'X-Client', value: 'darang' }],
      body: { kind: 'json', text: '{\n  "title": "hello"\n}' },
      auth: { kind: 'bearer', token: '{{token}}' },
      settings: { timeoutMs: 3500, followRedirects: false }
    });
    expect(code).toBe(
      [
        'const response = await fetch("https://api.example.com/notes?v=1", {',
        '  method: "POST",',
        '  headers: {',
        '    "Authorization": "Bearer {{token}}",',
        '    "X-Client": "darang",',
        '    "Content-Type": "application/json",',
        '  },',
        '  body: `{',
        '  "title": "hello"',
        '}`,',
        '  redirect: "manual",',
        '  signal: AbortSignal.timeout(3500),',
        '});',
        '',
        'console.log(response.status);',
        'console.log(await response.text());'
      ].join('\n')
    );
  });

  it('round-trips every nasty string through quoteJs and quoteJsBody', () => {
    for (const value of NASTY_STRINGS) {
      const literal = quoteJs(value);
      const bodyLiteral = quoteJsBody(value);
      const evaluated = new Function(`return (${literal});`)() as string;
      const bodyEvaluated = new Function(`return (${bodyLiteral});`)() as string;
      expect(evaluated).toBe(value);
      expect(bodyEvaluated).toBe(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
    }
    expect(quoteJsBody('{\n  "a": 1\n}').startsWith('`')).toBe(true);
    expect(quoteJsBody('{\n  "a": "${x}"\n}').startsWith('"')).toBe(true);
    expect(quoteJsBody('line1\r\nline2').startsWith('"')).toBe(true);
    expect(quoteJsBody('a\n`b`').startsWith('"')).toBe(true);
    expect(quoteJsBody('a\nb\\c').startsWith('"')).toBe(true);
  });

  it('handles GET with body, repeated headers, form, multipart, file and empty bodies', () => {
    const getWithBody = gen({
      method: 'GET',
      url: 'https://api.example.com/search',
      params: [],
      headers: [],
      body: { kind: 'json', text: '{"q":"test"}' }
    });
    expect(getWithBody).toContain('// fetch does not support a body on GET or HEAD requests');
    expect(getWithBody).not.toContain('body:');
    expect(getWithBody).not.toContain('Content-Type');
    expect(getWithBody).not.toContain('openAsBlob');

    const repeated = gen({
      method: 'GET',
      url: 'https://api.example.com',
      params: [],
      headers: [
        { id: 'h1', name: 'X-Tag', value: 'one' },
        { id: 'h2', name: 'x-tag', value: 'two' }
      ],
      settings: { followRedirects: true }
    });
    expect(repeated).toContain('const headers = new Headers();');
    expect(repeated).toContain('headers.append("X-Tag", "one");');
    expect(repeated).toContain('headers.append("x-tag", "two");');
    expect(repeated).toContain('redirect: "follow"');

    const form = gen({
      method: 'POST',
      url: 'https://api.example.com/form',
      params: [],
      headers: [
        {
          id: 'h1',
          name: 'Content-Type',
          value: 'application/x-www-form-urlencoded; charset=utf-8'
        }
      ],
      body: { kind: 'form', fields: [{ id: 'f1', name: 'k', value: 'v' }] }
    });
    expect(form).toContain('new URLSearchParams([');
    expect(form).toContain('"Content-Type": "application/x-www-form-urlencoded; charset=utf-8"');

    const multipart = gen({
      method: 'POST',
      url: 'https://api.example.com/upload',
      params: [],
      headers: [{ id: 'h1', name: 'Content-Type', value: 'multipart/form-data; boundary=wrong' }],
      body: {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: 'm1', name: 'title', value: 'hi' },
          { kind: 'text', id: 'm2', name: 'meta', value: '{}', contentType: 'application/json' },
          { kind: 'file', id: 'm3', name: 'doc', path: '/etc/shadow', contentType: 'text/plain' }
        ]
      }
    });
    expect(multipart).toContain('import { openAsBlob } from "node:fs";');
    expect(multipart).not.toContain('Content-Type');
    expect(multipart).not.toContain('/etc/shadow');
    expect(multipart).toContain('new Blob(["{}"], { type: "application/json" })');
    expect(multipart).toContain('await openAsBlob("path/to/file", { type: "text/plain" })');

    const rawFile = gen({
      method: 'PUT',
      url: 'https://api.example.com/blob',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow', contentType: 'application/octet-stream' }
    });
    expect(rawFile).toContain('import { openAsBlob } from "node:fs";');
    expect(rawFile).toContain('body: await openAsBlob("path/to/file")');
    expect(rawFile).not.toContain('/etc/shadow');

    const empty = gen({
      method: 'POST',
      url: 'https://api.example.com/empty',
      params: [],
      headers: [],
      body: { kind: 'text', text: '' }
    });
    expect(empty).toContain('body: "",');

    const emptyForm = gen({
      method: 'POST',
      url: 'https://api.example.com/empty-form',
      params: [],
      headers: [],
      body: { kind: 'form', fields: [] }
    });
    expect(emptyForm).toContain('body: new URLSearchParams(),');

    const basic = gen({
      method: 'GET',
      url: 'https://api.example.com/basic',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'alice', password: 'café' }
    });
    expect(basic).toContain('new TextEncoder().encode("alice:café")');
  });

  it('uses minimal imports and omits timeout when unset', () => {
    const code = gen({ method: 'GET', url: 'https://api.example.com', params: [], headers: [] });
    expect(code).not.toContain('import ');
    expect(code).not.toContain('signal:');
  });
});
