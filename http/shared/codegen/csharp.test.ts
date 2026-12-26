import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCode } from './index';
import { quoteCSharp, quoteCSharpBody } from './csharp';
import { NASTY_STRINGS } from './nastyStrings';

const gen = (request: HttpRequestTemplate): string => {
  const result = generateCode('csharp', request);
  if (!result.ok) throw new Error(result.message);
  return result.code;
};

describe('csharp codegen', () => {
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
        'using System;',
        'using System.Net.Http;',
        'using System.Text;',
        '',
        'using var handler = new HttpClientHandler { AllowAutoRedirect = false };',
        'using var client = new HttpClient(handler);',
        'client.Timeout = TimeSpan.FromMilliseconds(3500);',
        'using var request = new HttpRequestMessage(new HttpMethod("POST"), new Uri("https://api.example.com/notes?v=1"));',
        'request.Headers.TryAddWithoutValidation("Authorization", "Bearer {{token}}");',
        'request.Headers.TryAddWithoutValidation("X-Client", "darang");',
        'request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes("""',
        '{',
        '  "title": "hello"',
        '}',
        '"""));',
        'request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/json");',
        '',
        'using var response = await client.SendAsync(request);',
        'Console.WriteLine((int)response.StatusCode);',
        'Console.WriteLine(await response.Content.ReadAsStringAsync());'
      ].join('\n')
    );
  });

  it('escapes nasty strings without greedy hex escapes and guards raw strings', () => {
    for (const value of NASTY_STRINGS) {
      const literal = quoteCSharp(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
      expect(literal.startsWith('$"')).toBe(false);
      expect(literal.startsWith('@"')).toBe(false);
      const inner = literal.slice(1, -1);
      const unescaped = inner.replace(/\\\\/g, '');
      expect(inner).not.toMatch(/[\r\n\0\u2028\u2029]/);
      expect(unescaped).not.toMatch(/\\x[0-9a-f]/i);
      expect(inner.replace(/\\./g, '')).not.toContain('"');
    }
    expect(quoteCSharp('nul\x000')).toBe('"nul\\u00000"');
    expect(quoteCSharpBody('{\n  "a": 1\n}').startsWith('"""\n')).toBe(true);
    expect(quoteCSharpBody('a\n"""b').startsWith('"')).toBe(true);
    expect(quoteCSharpBody('line1\r\nline2').startsWith('"')).toBe(true);
  });

  it('places content headers on request.Content.Headers and handles every body kind', () => {
    const contentHeaderWithoutBody = gen({
      method: 'GET',
      url: 'https://api.example.com',
      params: [],
      headers: [
        { id: 'h1', name: 'Content-Type', value: 'application/json' },
        { id: 'h2', name: 'Content-Language', value: 'en' },
        { id: 'h3', name: 'X-Tag', value: 'one' },
        { id: 'h4', name: 'X-Tag', value: 'two' }
      ],
      settings: { followRedirects: true, timeoutMs: 0.5 }
    });
    expect(contentHeaderWithoutBody).toContain(
      'request.Content = new ByteArrayContent(Array.Empty<byte>());'
    );
    expect(contentHeaderWithoutBody).toContain(
      'request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/json");'
    );
    expect(contentHeaderWithoutBody).toContain(
      'request.Content.Headers.TryAddWithoutValidation("Content-Language", "en");'
    );
    expect(contentHeaderWithoutBody).toContain(
      'request.Headers.TryAddWithoutValidation("X-Tag", "one");'
    );
    expect(contentHeaderWithoutBody).toContain(
      'request.Headers.TryAddWithoutValidation("X-Tag", "two");'
    );
    expect(contentHeaderWithoutBody).toContain('TimeSpan.FromTicks(5000)');
    expect(contentHeaderWithoutBody).not.toContain('AllowAutoRedirect');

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
    expect(form).toContain('new FormUrlEncodedContent(new[]');
    expect(form).toContain('request.Content.Headers.Remove("Content-Type");');
    expect(form).toContain(
      'request.Content.Headers.TryAddWithoutValidation("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");'
    );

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
    expect(multipart).toContain('using System.IO;');
    expect(multipart).toContain('new MultipartFormDataContent()');
    expect(multipart).not.toContain('boundary=wrong');
    expect(multipart).not.toContain('/etc/shadow');

    const rawFile = gen({
      method: 'PUT',
      url: 'https://api.example.com/blob',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow' }
    });
    expect(rawFile).toContain('using var fileStream = File.OpenRead("path/to/file");');
    expect(rawFile).toContain('request.Content = new StreamContent(fileStream);');
    expect(rawFile).not.toContain('/etc/shadow');

    const empty = gen({
      method: 'GET',
      url: 'https://api.example.com/empty',
      params: [],
      headers: [],
      body: { kind: 'text', text: '' }
    });
    expect(empty).toContain('new ByteArrayContent(Encoding.UTF8.GetBytes(""))');

    const basic = gen({
      method: 'GET',
      url: 'https://api.example.com/basic',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'alice', password: 'pw' }
    });
    expect(basic).toContain('Convert.ToBase64String(Encoding.UTF8.GetBytes("alice:pw"))');
  });
});
