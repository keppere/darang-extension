import { describe, expect, it } from 'vitest';
import type { HttpBody, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { parseCurl } from './parseCurl';
import { quotePosix, writeCurl } from './writeCurl';

describe('quotePosix', () => {
  it('neutralizes quotes, command substitutions, variables, backticks and control operators', () => {
    const hostile = [
      "it's a test",
      "'; rm -rf / #",
      '$(whoami)',
      '`cat /etc/passwd`',
      '$HOME/${USER}',
      'line1\nline2',
      'a & b | c ; d > e < f',
      'back\\slash\\"double'
    ];
    for (const value of hostile) {
      const quoted = quotePosix(value);
      expect(quoted.startsWith("'")).toBe(true);
      expect(quoted.endsWith("'")).toBe(true);
      const cmd = `curl -H ${quotePosix(`X-Test: ${value}`)} 'https://api.example.com'`;
      const parsed = parseCurl(cmd);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.notes.some(n => n.kind === 'shell-expansion')).toBe(false);
      expect(parsed.request.headers[0].value).toBe(value);
    }
  });
});

describe('writeCurl round-trip', () => {
  const cases: Array<{ label: string; request: HttpRequestTemplate }> = [
    {
      label: 'simple GET with query params and {{references}}',
      request: {
        method: 'GET',
        url: 'https://api.example.com/items',
        params: [
          { id: 'p1', name: 'page', value: '2' },
          { id: 'p2', name: 'api_key', value: '{{apiKey}}' }
        ],
        headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer {{bearerToken}}' }]
      }
    },
    {
      label: 'POST JSON with quotes and shell metacharacters',
      request: {
        method: 'POST',
        url: 'https://api.example.com/notes',
        params: [],
        headers: [{ id: 'h1', name: 'Content-Type', value: 'application/json' }],
        body: { kind: 'json', text: '{"msg":"it\'s $(safe) `here` $VAR"}' },
        auth: { kind: 'basic', username: 'alice', password: '{{basicPassword}}' },
        settings: { followRedirects: true, timeoutMs: 3500 }
      }
    },
    {
      label: 'POST form urlencoded',
      request: {
        method: 'POST',
        url: 'https://api.example.com/form',
        params: [],
        headers: [],
        body: {
          kind: 'form',
          fields: [
            { id: 'f1', name: 'greeting', value: "hello 'world' & friends" },
            { id: 'f2', name: 'count', value: '42' }
          ]
        }
      }
    },
    {
      label: 'POST multipart with text and file part',
      request: {
        method: 'POST',
        url: 'https://api.example.com/upload',
        params: [],
        headers: [],
        body: {
          kind: 'multipart',
          parts: [
            { kind: 'text', id: 'pt1', name: 'title', value: '@literal-starting-with-at' },
            { kind: 'file', id: 'pt2', name: 'doc', path: '', contentType: 'text/plain' }
          ]
        },
        auth: { kind: 'bearer', token: '{{myBearer}}' }
      }
    },
    {
      label: 'PUT text body with custom content-type',
      request: {
        method: 'PUT',
        url: 'https://api.example.com/doc',
        params: [],
        headers: [{ id: 'h1', name: 'Content-Type', value: 'application/xml' }],
        body: { kind: 'text', text: '<doc/>', contentType: 'application/xml' }
      }
    },
    {
      label: 'PUT file body with empty path',
      request: {
        method: 'PUT',
        url: 'https://api.example.com/blob',
        params: [],
        headers: [{ id: 'h1', name: 'Content-Type', value: 'application/octet-stream' }],
        body: { kind: 'file', path: '', contentType: 'application/octet-stream' }
      }
    }
  ];

  for (const { label, request } of cases) {
    it(`round-trips cleanly: ${label}`, () => {
      const exported = writeCurl(request);
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      const parsed = parseCurl(exported.command);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.secrets).toEqual([]);
      expect(parsed.request.method).toBe(request.method);
      expect(parsed.request.url).toBe(request.url);
      expect(parsed.request.params.map(({ name, value }) => ({ name, value }))).toEqual(
        request.params.map(({ name, value }) => ({ name, value }))
      );
      expect(parsed.request.headers.map(({ name, value }) => ({ name, value }))).toEqual(
        request.headers.map(({ name, value }) => ({ name, value }))
      );
      expect(parsed.request.auth).toEqual(request.auth);
      expect(parsed.request.settings?.timeoutMs).toBe(request.settings?.timeoutMs);
      expect(parsed.request.settings?.followRedirects ?? true).toBe(
        request.settings?.followRedirects ?? true
      );

      if (request.body?.kind === 'form' && parsed.request.body?.kind === 'form') {
        expect(parsed.request.body.fields.map(({ name, value }) => ({ name, value }))).toEqual(
          request.body.fields.map(({ name, value }) => ({ name, value }))
        );
      } else if (request.body?.kind === 'multipart' && parsed.request.body?.kind === 'multipart') {
        expect(
          parsed.request.body.parts.map(p =>
            p.kind === 'file'
              ? { kind: p.kind, name: p.name, path: p.path, contentType: p.contentType }
              : p.kind === 'text'
                ? { kind: p.kind, name: p.name, value: p.value }
                : p
          )
        ).toEqual(
          request.body.parts.map(p =>
            p.kind === 'file'
              ? { kind: p.kind, name: p.name, path: p.path, contentType: p.contentType }
              : p.kind === 'text'
                ? { kind: p.kind, name: p.name, value: p.value }
                : p
          )
        );
      } else {
        expect(parsed.request.body).toEqual(request.body);
      }
    });
  }

  it('never exports local file paths or expands secret references', () => {
    const exported = writeCurl({
      method: 'POST',
      url: 'https://api.example.com/upload',
      params: [],
      headers: [],
      body: { kind: 'file', path: '/etc/shadow' },
      auth: { kind: 'bearer', token: '{{secretToken}}' }
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.command).toContain('{{secretToken}}');
    expect(exported.command).not.toContain('/etc/shadow');
  });

  it('passes the URL with --url so a URL starting with - cannot become an option', () => {
    for (const badUrl of ['-K/tmp/x', '-o/home/me/.bashrc']) {
      const exported = writeCurl({
        method: 'GET',
        url: badUrl,
        params: [],
        headers: []
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) continue;
      expect(exported.command).toContain(`--url '${badUrl}'`);
      const parsed = parseCurl(exported.command);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.notes).toEqual([]);
      }
    }
  });

  it('uses --form-string for hazardous text parts (including leading () and validates multipart content types', () => {
    const exported = writeCurl({
      method: 'POST',
      url: 'https://api.example.com/upload',
      params: [],
      headers: [],
      body: {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: 'p1', name: 'a', value: '@/etc/passwd', contentType: 'text/plain' },
          { kind: 'text', id: 'p2', name: 'b', value: '</etc/hosts', contentType: 'text/plain' },
          { kind: 'text', id: 'p3', name: 'c', value: 'x;filename=y', contentType: 'text/plain' },
          { kind: 'text', id: 'p4', name: 'd', value: 'say "hi"', contentType: 'text/plain' },
          {
            kind: 'text',
            id: 'p5',
            name: 'e',
            value: 'safe',
            contentType: 'text/plain;filename=evil'
          },
          {
            kind: 'text',
            id: 'p6',
            name: 'f',
            value: 'safe2',
            contentType: 'text/plain\r\nX-Inject: 1'
          },
          {
            kind: 'text',
            id: 'p7',
            name: 'g',
            value: 'ok',
            contentType: 'application/json'
          },
          {
            kind: 'file',
            id: 'p8',
            name: 'doc',
            path: '/etc/shadow',
            contentType: 'text/plain;headers=X'
          },
          {
            kind: 'text',
            id: 'p9',
            name: 'paren',
            value: '(nested)',
            contentType: 'text/plain'
          }
        ]
      }
    });

    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const curl = exported.command;
    expect(curl).toContain("--form-string 'a=@/etc/passwd'");
    expect(curl).toContain("--form-string 'b=</etc/hosts'");
    expect(curl).toContain("--form-string 'c=x;filename=y'");
    expect(curl).toContain('--form-string \'d=say "hi"\'');
    expect(curl).toContain("--form-string 'e=safe'");
    expect(curl).toContain("--form-string 'f=safe2'");
    expect(curl).toContain("-F 'g=ok;type=application/json'");
    expect(curl).toContain("-F 'doc=@'");
    expect(curl).toContain("--form-string 'paren=(nested)'");
    expect(curl).not.toContain('filename=evil');
    expect(curl).not.toContain('X-Inject');
    expect(curl).not.toContain('headers=X');
    expect(exported.notes).toContainEqual({ kind: 'content-type-dropped', name: 'paren' });
    expect(exported.notes).toContainEqual({ kind: 'content-type-dropped', name: 'doc' });
  });

  it('drops headers and api-key headers whose name is not a valid HTTP header token', () => {
    const exported = writeCurl({
      method: 'GET',
      url: 'https://api.example.com/items',
      params: [],
      headers: [
        { id: 'h1', name: '@/etc/passwd', value: '' },
        { id: 'h2', name: 'Bad Name', value: '1' },
        { id: 'h3', name: 'X-Good', value: 'ok' }
      ],
      auth: {
        kind: 'api-key',
        placement: 'header',
        name: '@/etc/shadow',
        value: '{{key}}'
      }
    });

    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.command).not.toContain('/etc/passwd');
    expect(exported.command).not.toContain('/etc/shadow');
    expect(exported.command).not.toContain('Bad Name');
    expect(exported.command).toContain("-H 'X-Good: ok'");
    expect(exported.notes).toContainEqual({ kind: 'header-dropped', name: '@/etc/passwd' });
  });

  it('percent-encodes the name part of --data-urlencode fields while keeping {{references}}', () => {
    const request: HttpRequestTemplate = {
      method: 'POST',
      url: 'https://api.example.com/form',
      params: [],
      headers: [],
      body: {
        kind: 'form',
        fields: [
          { id: 'f1', name: 'user[first name]', value: 'a & b' },
          { id: 'f2', name: 'a=b@c', value: 'val' },
          { id: 'f3', name: '{{fieldName}}', value: '{{fieldVal}}' }
        ]
      }
    };
    const exported = writeCurl(request);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.command).toContain("--data-urlencode 'user%5Bfirst%20name%5D=a & b'");
    expect(exported.command).toContain("--data-urlencode 'a%3Db%40c=val'");
    expect(exported.command).toContain("--data-urlencode '{{fieldName}}={{fieldVal}}'");

    const parsed = parseCurl(exported.command);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.request.body?.kind !== 'form') return;
    expect(parsed.request.body.fields.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'user[first name]', value: 'a & b' },
      { name: 'a=b@c', value: 'val' },
      { name: '{{fieldName}}', value: '{{fieldVal}}' }
    ]);
  });

  it('does not let the name of a part name a file and notes the = in the name', () => {
    const name = 'x=@/etc/passwd;a';
    const exported = writeCurl({
      method: 'POST',
      url: 'https://a.test',
      params: [],
      headers: [],
      body: {
        kind: 'multipart',
        parts: [
          { kind: 'text', id: '1', name, value: 'v', contentType: 'text/plain' },
          { kind: 'file', id: '2', name, path: '' }
        ]
      }
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.command).toContain(`--form-string '${name}=v'`);
    expect(exported.command).not.toContain('-F ');
    expect(exported.notes).toContainEqual({ kind: 'multipart-part-name-equals', name });
  });

  it('refuses non-http/https literal schemes and control characters in method, headers, and auth', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://files.example.com/a',
      'gopher://127.0.0.1:70/',
      'javascript:alert(1)'
    ]) {
      expect(writeCurl({ method: 'GET', url, params: [], headers: [] }).ok).toBe(false);
    }

    expect(
      writeCurl({ method: 'GET\r\nX-Inject: 1', url: 'https://a.test', params: [], headers: [] }).ok
    ).toBe(false);
    expect(
      writeCurl({
        method: 'GET',
        url: 'https://a.test',
        params: [],
        headers: [{ id: 'h1', name: 'X-Test', value: 'ok\r\nEvil: 1' }]
      }).ok
    ).toBe(false);
    expect(
      writeCurl({
        method: 'GET',
        url: 'https://a.test',
        params: [],
        headers: [],
        auth: { kind: 'basic', username: 'a\nb', password: 'pw' }
      }).ok
    ).toBe(false);
    expect(
      writeCurl({
        method: 'GET',
        url: 'https://a.test',
        params: [],
        headers: [],
        auth: { kind: 'basic', username: 'a', password: 'pw\0' }
      }).ok
    ).toBe(false);
    expect(
      writeCurl({
        method: 'GET',
        url: 'https://a.test',
        params: [],
        headers: [],
        auth: { kind: 'bearer', token: 'tok\nline2' }
      }).ok
    ).toBe(false);
  });

  it('places query before #, adds --globoff for braces/brackets, formats decimal times and notes omissions', () => {
    const exported = writeCurl({
      method: 'GET',
      url: 'https://[::1]/items/{{id}}#section',
      params: [{ id: 'p1', name: 'a', value: '1' }],
      headers: [],
      settings: { timeoutMs: 0.001 },
      auth: {
        kind: 'oauth2',
        grant: 'client-credentials',
        authorizationUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: 'c',
        clientSecret: '{{s}}',
        scope: ''
      },
      body: { kind: 'unsupported', original: { mode: 'custom' } }
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.command).toContain('--globoff');
    expect(exported.command).toContain("--url 'https://[::1]/items/{{id}}?a=1#section'");
    expect(exported.command).toContain('--max-time 0.000001');
    expect(exported.command).not.toContain('e-');
    expect(exported.notes).toContainEqual({ kind: 'oauth2-omitted' });
    expect(exported.notes).toContainEqual({ kind: 'unsupported-body-omitted' });

    const colonUser = writeCurl({
      method: 'GET',
      url: 'https://a.test',
      params: [],
      headers: [],
      auth: { kind: 'basic', username: 'user:with:colon', password: '{{pw}}' }
    });
    expect(colonUser.ok).toBe(true);
    if (colonUser.ok) {
      expect(colonUser.command).not.toContain('-u ');
      expect(colonUser.notes).toContainEqual({ kind: 'basic-username-colon' });
    }
  });
});

describe('writeCurl and what cURL does on its own', () => {
  const bare = { url: 'https://api.example.com/x', params: [], headers: [] };
  const commandFor = (request: HttpRequestTemplate): string => {
    const exported = writeCurl(request);
    if (!exported.ok) throw new Error(exported.message);
    return exported.command;
  };

  it('follows redirects as Darang does, unless the request says not to', () => {
    expect(commandFor({ ...bare, method: 'GET' })).toContain('-L');
    expect(
      commandFor({ ...bare, method: 'GET', settings: { followRedirects: false } })
    ).not.toContain('-L');
  });

  it('leaves the method to cURL where it chooses the same one', () => {
    const form: HttpBody = { kind: 'form', fields: [{ id: 'f', name: 'a', value: '1' }] };
    expect(commandFor({ ...bare, method: 'POST', body: form })).not.toContain('-X');
    expect(commandFor({ ...bare, method: 'GET', body: form })).toContain("-X 'GET'");
    expect(commandFor({ ...bare, method: 'POST' })).toContain("-X 'POST'");
  });

  it('asks for the head without waiting for a body', () => {
    const command = commandFor({ ...bare, method: 'HEAD' });
    expect(command).toContain('--head');
    expect(command).not.toContain('-X');
  });

  it('leaves the content type of a multipart body to cURL, which knows the boundary', () => {
    const command = commandFor({
      ...bare,
      method: 'POST',
      headers: [{ id: 'h', name: 'content-type', value: 'multipart/form-data; boundary=wrong' }],
      body: { kind: 'multipart', parts: [{ kind: 'text', id: 'p', name: 'a', value: '1' }] }
    });
    expect(command).not.toContain('boundary');
  });
});
