import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCode } from './index';
import { quoteGo, quoteGoBody } from './go';
import { NASTY_STRINGS } from './nastyStrings';
import { hasLoneSurrogate } from './shared';

const gen = (request: HttpRequestTemplate): string => {
  const result = generateCode('go', request);
  if (!result.ok) throw new Error(result.message);
  return result.code;
};

describe('go codegen', () => {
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
        'package main',
        '',
        'import (',
        '\t"fmt"',
        '\t"io"',
        '\t"log"',
        '\t"net/http"',
        '\t"strings"',
        '\t"time"',
        ')',
        '',
        'func main() {',
        '\treq, err := http.NewRequest("POST", "https://api.example.com/notes?v=1", strings.NewReader(`{',
        '  "title": "hello"',
        '}))`',
        ''
      ]
        .join('\n')
        .replace('}))`', '}`))')
        .slice(0, -1) +
        [
          '',
          '\tif err != nil {',
          '\t\tlog.Fatal(err)',
          '\t}',
          '\treq.Header.Add("Authorization", "Bearer {{token}}")',
          '\treq.Header.Add("X-Client", "darang")',
          '\treq.Header.Add("Content-Type", "application/json")',
          '\tclient := &http.Client{',
          '\t\tTimeout: 3500 * time.Millisecond,',
          '\t\tCheckRedirect: func(req *http.Request, via []*http.Request) error {',
          '\t\t\treturn http.ErrUseLastResponse',
          '\t\t},',
          '\t}',
          '\tresp, err := client.Do(req)',
          '\tif err != nil {',
          '\t\tlog.Fatal(err)',
          '\t}',
          '\tdefer resp.Body.Close()',
          '\trespBody, err := io.ReadAll(resp.Body)',
          '\tif err != nil {',
          '\t\tlog.Fatal(err)',
          '\t}',
          '\tfmt.Println(resp.StatusCode)',
          '\tfmt.Println(string(respBody))',
          '}'
        ].join('\n')
    );
  });

  it('escapes nasty strings and replaces lone surrogates with U+FFFD', () => {
    for (const value of NASTY_STRINGS) {
      const literal = quoteGo(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
      const inner = literal.slice(1, -1);
      expect(inner).not.toMatch(/[\r\n\0\u2028\u2029]/);
      expect(hasLoneSurrogate(inner)).toBe(false);
      expect(inner.replace(/\\./g, '')).not.toContain('"');
    }
    expect(quoteGo('\ud800')).toBe('"\\uFFFD"');
    expect(quoteGo('nul\x000')).toBe('"nul\\x000"');
    expect(quoteGoBody('{\n  "a": "b\\"c"\n}').startsWith('`')).toBe(true);
    expect(quoteGoBody('a\n`b`').startsWith('"')).toBe(true);
    expect(quoteGoBody('line1\r\nline2').startsWith('"')).toBe(true);
  });

  it('handles req.Host, repeated headers, GET with body, form, multipart, file and empty bodies', () => {
    const withHost = gen({
      method: 'GET',
      url: 'https://127.0.0.1/path',
      params: [],
      headers: [
        { id: 'h1', name: 'Host', value: 'example.com' },
        { id: 'h2', name: 'X-Tag', value: 'one' },
        { id: 'h3', name: 'X-Tag', value: 'two' }
      ],
      settings: { followRedirects: true, timeoutMs: 0.5 }
    });
    expect(withHost).toContain('\treq.Host = "example.com"');
    expect(withHost).not.toContain('req.Header.Add("Host"');
    expect(withHost).toContain('\treq.Header.Add("X-Tag", "one")');
    expect(withHost).toContain('\treq.Header.Add("X-Tag", "two")');
    expect(withHost).toContain('Timeout: 500 * time.Microsecond,');
    expect(withHost).not.toContain('CheckRedirect');
    expect(withHost).not.toContain('"strings"');

    const getWithBody = gen({
      method: 'GET',
      url: 'https://api.example.com/search',
      params: [],
      headers: [],
      body: { kind: 'text', text: '' }
    });
    expect(getWithBody).toContain('strings.NewReader("")');

    const form = gen({
      method: 'POST',
      url: 'https://api.example.com/form',
      params: [],
      headers: [],
      body: {
        kind: 'form',
        fields: [
          { id: 'f1', name: 'b', value: '2' },
          { id: 'f2', name: 'a', value: '1' }
        ]
      }
    });
    expect(form).toContain('"net/url"');
    expect(form).toContain('req.Header.Set("Content-Type", "application/x-www-form-urlencoded")');
    expect(form).toContain('{"b", "2"},');

    const formCustomType = gen({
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
      body: { kind: 'form', fields: [{ id: 'f1', name: 'a', value: '1' }] }
    });
    expect(formCustomType).not.toContain('req.Header.Set("Content-Type"');
    expect(formCustomType).toContain(
      'req.Header.Add("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")'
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
    expect(multipart).toContain('"mime/multipart"');
    expect(multipart).toContain('"net/textproto"');
    expect(multipart).toContain('req.Header.Set("Content-Type", writer.FormDataContentType())');
    expect(multipart).not.toContain('boundary=wrong');
    expect(multipart).not.toContain('/etc/shadow');

    const rawFile = gen({
      method: 'PUT',
      url: 'https://api.example.com/blob',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow' }
    });
    expect(rawFile).toContain('os.ReadFile("path/to/file")');
    expect(rawFile).not.toContain('/etc/shadow');

    const basic = gen({
      method: 'GET',
      url: 'https://api.example.com/basic',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'alice', password: 'pw' }
    });
    expect(basic).toContain('req.SetBasicAuth("alice", "pw")');
    expect(basic).not.toContain('"time"');
  });
});
