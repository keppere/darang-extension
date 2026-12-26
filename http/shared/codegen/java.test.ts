import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { generateCode } from './index';
import { quoteJava, quoteJavaBody } from './java';
import { NASTY_STRINGS } from './nastyStrings';

const gen = (request: HttpRequestTemplate) => {
  const result = generateCode('java', request);
  if (!result.ok) throw new Error(result.message);
  return result;
};

describe('java codegen', () => {
  it('matches the exact full example for POST multi-line JSON', () => {
    const { code, notes } = gen({
      method: 'POST',
      url: 'https://api.example.com/notes',
      params: [{ id: 'p1', name: 'v', value: '1' }],
      headers: [{ id: 'h1', name: 'X-Client', value: 'darang' }],
      body: { kind: 'json', text: '{\n  "title": "hello"\n}' },
      auth: { kind: 'bearer', token: '{{token}}' },
      settings: { timeoutMs: 3500, followRedirects: false }
    });
    expect(notes).toEqual([]);
    expect(code).toBe(
      [
        'import java.net.URI;',
        'import java.net.http.HttpClient;',
        'import java.net.http.HttpRequest;',
        'import java.net.http.HttpResponse;',
        'import java.nio.charset.StandardCharsets;',
        'import java.time.Duration;',
        '',
        'public class Main {',
        '    public static void main(String[] args) throws Exception {',
        '        var client = HttpClient.newBuilder()',
        '            .followRedirects(HttpClient.Redirect.NEVER)',
        '            .build();',
        '        var request = HttpRequest.newBuilder()',
        '            .uri(URI.create("https://api.example.com/notes?v=1"))',
        '            .header("Authorization", "Bearer {{token}}")',
        '            .header("X-Client", "darang")',
        '            .header("Content-Type", "application/json")',
        '            .timeout(Duration.ofMillis(3500L))',
        '            .method("POST", HttpRequest.BodyPublishers.ofString("""',
        '{',
        '  "title": "hello"',
        '}""", StandardCharsets.UTF_8))',
        '            .build();',
        '        var response = client.send(request, HttpResponse.BodyHandlers.ofString());',
        '        System.out.println(response.statusCode());',
        '        System.out.println(response.body());',
        '    }',
        '}'
      ].join('\n')
    );
  });

  it('escapes nasty strings without JLS §3.3 unicode-escape traps and guards text blocks', () => {
    for (const value of NASTY_STRINGS) {
      const literal = quoteJava(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
      const inner = literal.slice(1, -1);
      const unescaped = inner.replace(/\\\\/g, '');
      expect(inner).not.toMatch(/[\r\n\0\u2028\u2029]/);
      expect(unescaped).not.toContain('\\u000a');
      expect(unescaped).not.toContain('\\u000d');
      expect(unescaped).not.toContain('\\u0022');
      expect(unescaped).not.toContain('\\u005c');
      expect(inner.replace(/\\./g, '')).not.toContain('"');
    }
    expect(quoteJava('nul\x000')).toBe('"nul\\0000"');
    expect(quoteJava('literal \\u000a')).toBe('"literal \\\\u000a"');
    expect(quoteJavaBody('{\n  "a": 1\n}').startsWith('"""\n')).toBe(true);
    expect(quoteJavaBody('  {\n    "allIndented": true\n  }').startsWith('"')).toBe(true);
    expect(quoteJavaBody('{\n  "a": "x" \n}').startsWith('"')).toBe(true);
    expect(quoteJavaBody('a\n"""b').startsWith('"')).toBe(true);
    expect(quoteJavaBody('a\nb\\c').startsWith('"')).toBe(true);
    expect(quoteJavaBody('line1\r\nline2').startsWith('"')).toBe(true);
    expect(quoteJavaBody('line1\nend"').startsWith('"')).toBe(true);
  });

  it('omits restricted headers with notes and handles every body kind', () => {
    const restricted = gen({
      method: 'GET',
      url: 'https://api.example.com',
      params: [],
      headers: [
        { id: 'h1', name: 'Host', value: 'other.example.com' },
        { id: 'h2', name: 'Content-Length', value: '12' },
        { id: 'h3', name: 'Connection', value: 'close' },
        { id: 'h4', name: 'X-Tag', value: 'one' },
        { id: 'h5', name: 'X-Tag', value: 'two' }
      ],
      settings: { followRedirects: true, timeoutMs: 0.5 }
    });
    expect(restricted.code).not.toContain('"Host"');
    expect(restricted.code).not.toContain('"Content-Length"');
    expect(restricted.code).not.toContain('"Connection"');
    expect(restricted.code).toContain('.header("X-Tag", "one")');
    expect(restricted.code).toContain('.header("X-Tag", "two")');
    expect(restricted.code).toContain('HttpClient.Redirect.NORMAL');
    expect(restricted.code).toContain('Duration.ofNanos(500000L)');
    expect(restricted.notes).toEqual([
      { kind: 'restricted-header-omitted', name: 'Host' },
      { kind: 'restricted-header-omitted', name: 'Content-Length' },
      { kind: 'restricted-header-omitted', name: 'Connection' }
    ]);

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
    expect(multipart.code).toContain('multipart/form-data; boundary=----darang-boundary');
    expect(multipart.code).not.toContain('boundary=wrong');
    expect(multipart.code).not.toContain('/etc/shadow');
    expect(multipart.code).toContain('Files.readAllBytes(Path.of("path/to/file"))');

    const form = gen({
      method: 'POST',
      url: 'https://api.example.com/form',
      params: [],
      headers: [],
      body: { kind: 'form', fields: [{ id: 'f1', name: 'k', value: 'v' }] }
    });
    expect(form.code).toContain('.header("Content-Type", "application/x-www-form-urlencoded")');
    expect(form.code).toContain('URLEncoder.encode');

    const rawFile = gen({
      method: 'PUT',
      url: 'https://api.example.com/blob',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow' }
    });
    expect(rawFile.code).toContain('BodyPublishers.ofFile(Path.of("path/to/file"))');
    expect(rawFile.code).not.toContain('/etc/shadow');

    const empty = gen({
      method: 'GET',
      url: 'https://api.example.com/empty',
      params: [],
      headers: [],
      body: { kind: 'text', text: '' }
    });
    expect(empty.code).toContain('BodyPublishers.ofString("", StandardCharsets.UTF_8)');

    const basic = gen({
      method: 'GET',
      url: 'https://api.example.com/basic',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'alice', password: 'pw' }
    });
    expect(basic.code).toContain(
      'Base64.getEncoder().encodeToString("alice:pw".getBytes(StandardCharsets.UTF_8))'
    );
  });
});
