import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCode } from './index';
import { NASTY_STRINGS } from './nastyStrings';
import { quotePython, quotePythonBody } from './python';

const gen = (request: HttpRequestTemplate): string => {
  const result = generateCode('python', request);
  if (!result.ok) throw new Error(result.message);
  return result.code;
};

describe('python codegen', () => {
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
        'import requests',
        '',
        'headers = {',
        '    "Authorization": "Bearer {{token}}",',
        '    "X-Client": "darang",',
        '    "Content-Type": "application/json",',
        '}',
        'response = requests.request(',
        '    "POST",',
        '    "https://api.example.com/notes?v=1",',
        '    headers=headers,',
        '    data="""{',
        '  "title": "hello"',
        '}""",',
        '    allow_redirects=False,',
        '    timeout=3.5,',
        ')',
        '',
        'print(response.status_code)',
        'print(response.text)'
      ].join('\n')
    );
  });

  it('escapes nasty strings safely and uses triple quotes only when safe', () => {
    for (const value of NASTY_STRINGS) {
      const literal = quotePython(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
      expect(literal.startsWith('f"')).toBe(false);
      // No unescaped quotes, CR, LF, NUL, U+2028 or U+2029 inside the double-quoted literal.
      const inner = literal.slice(1, -1);
      expect(inner).not.toMatch(/[\r\n\0\u2028\u2029]/);
      expect(inner.replace(/\\./g, '')).not.toContain('"');
    }
    expect(quotePython('nul\x000')).toBe('"nul\\x000"');
    expect(quotePythonBody('{\n  "a": 1\n}').startsWith('"""')).toBe(true);
    expect(quotePythonBody('a\n"""b').startsWith('"')).toBe(true);
    expect(quotePythonBody('a\nb\\c').startsWith('"')).toBe(true);
    expect(quotePythonBody('line1\r\nline2').startsWith('"')).toBe(true);
    expect(quotePythonBody('line1\nend"').startsWith('"')).toBe(true);
  });

  it('encodes non-ASCII and lone-surrogate data as UTF-8 bytes and handles all body kinds', () => {
    const nonAscii = gen({
      method: 'POST',
      url: 'https://api.example.com/unicode',
      params: [],
      headers: [],
      body: { kind: 'text', text: 'café 🚀' }
    });
    expect(nonAscii).toContain('data="café 🚀".encode("utf-8")');

    const loneSurrogate = gen({
      method: 'POST',
      url: 'https://api.example.com/surrogate',
      params: [],
      headers: [],
      body: { kind: 'text', text: 'bad\ud800' }
    });
    expect(loneSurrogate).toContain('data="bad\\ud800".encode("utf-8", "replace")');

    const repeated = gen({
      method: 'GET',
      url: 'https://api.example.com',
      params: [],
      headers: [
        { id: 'h1', name: 'X-Tag', value: 'one' },
        { id: 'h2', name: 'x-tag', value: 'two' },
        { id: 'h3', name: 'Cookie', value: 'a=1' },
        { id: 'h4', name: 'cookie', value: 'b=2' }
      ],
      settings: { followRedirects: true, timeoutMs: 0.001 }
    });
    expect(repeated).toContain('"X-Tag": "one" + ", " + "two",');
    expect(repeated).toContain('"Cookie": "a=1" + "; " + "b=2",');
    expect(repeated).toContain('allow_redirects=True');
    expect(repeated).toContain('timeout=0.000001');

    const getWithBody = gen({
      method: 'GET',
      url: 'https://api.example.com/search',
      params: [],
      headers: [],
      body: { kind: 'text', text: 'hello' }
    });
    expect(getWithBody).toContain('data="hello"');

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
    expect(form).toContain('data = [\n    ("k", "v"),\n]');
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
    expect(multipart).not.toContain('Content-Type');
    expect(multipart).not.toContain('/etc/shadow');
    expect(multipart).toContain('with open("path/to/file", "rb") as file_0:');
    expect(multipart).toContain('("meta", (None, "{}", "application/json")),');
    expect(multipart).toContain('("doc", ("file", file_0, "text/plain")),');

    const rawFile = gen({
      method: 'PUT',
      url: 'https://api.example.com/blob',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow' }
    });
    expect(rawFile).toContain('with open("path/to/file", "rb") as file_0:');
    expect(rawFile).toContain('data=file_0');
    expect(rawFile).not.toContain('/etc/shadow');

    const empty = gen({
      method: 'POST',
      url: 'https://api.example.com/empty',
      params: [],
      headers: [],
      body: { kind: 'text', text: '' }
    });
    expect(empty).toContain('data=""');

    const basic = gen({
      method: 'GET',
      url: 'https://api.example.com/basic',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'alice', password: 'pw' }
    });
    expect(basic).toContain('auth=("alice", "pw")');
  });

  it('omits base64 when basic auth is not used', () => {
    const code = gen({ method: 'GET', url: 'https://api.example.com', params: [], headers: [] });
    expect(code).not.toContain('import base64');
  });
});
