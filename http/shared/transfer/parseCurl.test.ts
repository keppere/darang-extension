import { describe, expect, it } from 'vitest';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { MAX_IMPORT_BYTES } from './bounds';
import { parseCurl } from './parseCurl';

describe('parseCurl', () => {
  it('parses POSIX quoting, line continuations, JSON body, headers and auth', () => {
    const cmd = `curl -X POST \\\n  'https://api.example.com/v1/items?page=2&api_key=query-secret' \\\n  -H "Content-Type: application/json" \\\n  -H 'Authorization: Bearer tok-123' \\\n  -A 'DarangTest/1.0' \\\n  -e 'https://ref.example.com' \\\n  -b 'sid=cookie-secret' \\\n  -L --max-time 4.5 --compressed \\\n  --data-raw $'{"note":"line1\\nline2","quote":"it\\'s"}'`;
    const result = parseCurl(cmd);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.request.method).toBe('POST');
    expect(result.request.url).toBe('https://api.example.com/v1/items');
    expect(result.request.params.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'page', value: '2' },
      { name: 'api_key', value: '{{apiKey}}' }
    ]);
    expect(result.request.body).toEqual({
      kind: 'json',
      text: '{"note":"line1\nline2","quote":"it\'s"}'
    });
    expect(result.request.settings).toEqual({ followRedirects: true, timeoutMs: 4500 });
    expect(result.secrets.map(s => s.value)).toEqual(['query-secret', 'tok-123', 'cookie-secret']);

    const check = findLiteralSecrets({
      ...emptyCollection(),
      items: [{ kind: 'request', id: 'r1', name: 't', request: result.request }]
    });
    expect(check).toEqual([]);
  });

  it('parses Windows cmd format with caret escapes and line continuations', () => {
    const cmd = [
      'curl ^"https://api.example.com/items?a=1^&b=2^" ^',
      '  -H ^"Content-Type: application/json^" ^',
      '  --data-raw ^"^{^\\^"name^\\^":^\\^"alice^\\^"^}^"'
    ].join('\r\n');
    const result = parseCurl(cmd);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.request.method).toBe('POST');
    expect(result.request.url).toBe('https://api.example.com/items');
    expect(result.request.params.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'a', value: '1' },
      { name: 'b', value: '2' }
    ]);
    expect(result.request.body).toEqual({ kind: 'json', text: '{"name":"alice"}' });
  });

  it('parses classic Windows cmd format with double quotes and caret continuations', () => {
    const cmd =
      'curl.exe "https://api.example.com/v1" ^\n  -H "X-Test: hello" ^\n  -d "{\\"ok\\":true}"';
    const result = parseCurl(cmd);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.body).toEqual({ kind: 'text', text: '{"ok":true}' });
  });

  it('never executes shell expansions and reports them in notes', () => {
    const cmd = 'curl "https://api.example.com/$ENV_PATH" -H "X-One: $(whoami)" -H "X-Two: `id`"';
    const result = parseCurl(cmd);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.request.url).toBe('https://api.example.com/$ENV_PATH');
    expect(result.request.headers.map(h => h.value)).toEqual(['$(whoami)', '`id`']);
    expect(result.notes).toContainEqual({ kind: 'shell-expansion', count: 3 });

    const cmdEnv = 'curl.exe "https://api.example.com/%API_PATH%" -H "X-Key: %MY_VAR%"';
    const envRes = parseCurl(cmdEnv);
    expect(envRes.ok).toBe(true);
    if (!envRes.ok) return;
    expect(envRes.request.url).toBe('https://api.example.com/%API_PATH%');
    expect(envRes.notes).toContainEqual({ kind: 'shell-expansion', count: 2 });
  });

  it('clears @file paths in -d and -F and reports them', () => {
    const dataFile = parseCurl('curl -X POST https://api.example.com/upload -d @/etc/passwd');
    expect(dataFile.ok).toBe(true);
    if (dataFile.ok) {
      expect(dataFile.request.body).toEqual({ kind: 'file', path: '' });
      expect(dataFile.notes).toContainEqual({ kind: 'file-path-cleared', count: 1 });
    }

    const form = parseCurl(
      'curl https://api.example.com/upload -F "title=hello" -F "doc=@/etc/hosts;type=text/plain" --form-string "raw=@not-a-file"'
    );
    expect(form.ok).toBe(true);
    if (form.ok) {
      expect(form.request.body?.kind).toBe('multipart');
      if (form.request.body?.kind === 'multipart') {
        expect(
          form.request.body.parts.map(p =>
            p.kind === 'file'
              ? { kind: p.kind, name: p.name, path: p.path, contentType: p.contentType }
              : p.kind === 'text'
                ? { kind: p.kind, name: p.name, value: p.value }
                : p
          )
        ).toEqual([
          { kind: 'text', name: 'title', value: 'hello' },
          { kind: 'file', name: 'doc', path: '', contentType: 'text/plain' },
          { kind: 'text', name: 'raw', value: '@not-a-file' }
        ]);
      }
      expect(form.notes).toContainEqual({ kind: 'file-path-cleared', count: 1 });
    }
  });

  it('handles combined short flags, attached values, --opt=value, -G, -I, --json, -u and --oauth2-bearer', () => {
    const combined = parseCurl(
      'curl -sSLk -XPUT --url=https://api.example.com/x -u alice:s3cr3t -x http://proxy:8080 --cert /a.pem --key /k.pem --cacert /ca.pem'
    );
    expect(combined.ok).toBe(true);
    if (combined.ok) {
      expect(combined.request.method).toBe('PUT');
      expect(combined.request.settings).toEqual({ followRedirects: true });
      expect(combined.request.auth).toEqual({
        kind: 'basic',
        username: 'alice',
        password: '{{basicPassword}}'
      });
      expect(combined.secrets).toEqual([{ name: 'basicPassword', value: 's3cr3t' }]);
      expect(combined.notes).toEqual(
        expect.arrayContaining([
          { kind: 'connection-option', name: '-k' },
          { kind: 'connection-option', name: '-x' },
          { kind: 'connection-option', name: '--cert' },
          { kind: 'connection-option', name: '--key' },
          { kind: 'connection-option', name: '--cacert' }
        ])
      );
    }

    const getWithData = parseCurl(
      'curl -G https://api.example.com/search --data-urlencode "q=hello world" -d "page=1"'
    );
    expect(getWithData.ok).toBe(true);
    if (getWithData.ok) {
      expect(getWithData.request.method).toBe('GET');
      expect(getWithData.request.body).toBeUndefined();
      expect(getWithData.request.params.map(({ name, value }) => ({ name, value }))).toEqual([
        { name: 'q', value: 'hello world' },
        { name: 'page', value: '1' }
      ]);
    }

    const head = parseCurl('curl -I https://api.example.com/ping --oauth2-bearer my-token');
    expect(head.ok).toBe(true);
    if (head.ok) {
      expect(head.request.method).toBe('HEAD');
      expect(head.request.auth).toEqual({ kind: 'bearer', token: '{{bearerToken}}' });
      expect(head.secrets).toEqual([{ name: 'bearerToken', value: 'my-token' }]);
    }

    const json = parseCurl('curl --json \'{"a":1}\' https://api.example.com/j');
    expect(json.ok).toBe(true);
    if (json.ok) {
      expect(json.request.method).toBe('POST');
      expect(json.request.body).toEqual({ kind: 'json', text: '{"a":1}' });
    }
  });

  it('notes unknown options without guessing the next token is their value', () => {
    const res = parseCurl('curl --future-flag https://api.example.com/keep --future-kv=123');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.request.url).toBe('https://api.example.com/keep');
    expect(res.notes).toContainEqual({ kind: 'unknown-option', name: '--future-flag' });
    expect(res.notes).toContainEqual({ kind: 'unknown-option', name: '--future-kv' });
  });

  it('skips known non-request value options without mistaking their value for the URL', () => {
    const outRes = parseCurl('curl -o out.txt --write-out "%{http_code}" https://a.test/data');
    expect(outRes.ok).toBe(true);
    if (outRes.ok) {
      expect(outRes.request.url).toBe('https://a.test/data');
      expect(outRes.notes).toEqual(
        expect.arrayContaining([
          { kind: 'unknown-option', name: '-o' },
          { kind: 'unknown-option', name: '--write-out' }
        ])
      );
    }

    const richRes = parseCurl(
      [
        'curl',
        '-c cookies.txt',
        '-D headers.txt',
        '-T /etc/passwd',
        '-r 0-499',
        '-K /etc/curlrc',
        '-y 10 -Y 100 -z 2026-01-01 -C - -P eth0 -Q "DELE a" -t TTYPE=vt100',
        '--connect-timeout 5 --retry 3 --retry-delay 1 --retry-max-time 20',
        '--limit-rate 100K --max-redirs 5 --output-dir /tmp',
        '--trace t.log --trace-ascii ta.log --stderr err.log --create-dirs',
        '--unix-socket /var/run/docker.sock --dns-servers 1.1.1.1 --doh-url https://dns.test/dns-query',
        '--keepalive-time 30 --local-port 4000-4010',
        '--proto =https --proto-default https --proto-redir =https',
        '--aws-sigv4 aws:amz:us-east-1:s3',
        '--variable host=evil.test',
        '--expand-header "X-Host: {{host}}"',
        '--expand-url https://{{host}}/nope',
        'https://a.test/final'
      ].join(' ')
    );
    expect(richRes.ok).toBe(true);
    if (!richRes.ok) return;
    expect(richRes.request.url).toBe('https://a.test/final');
    expect(richRes.request.headers.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'Range', value: 'bytes=0-499' }
    ]);
    expect(richRes.notes).toContainEqual({ kind: 'file-path-cleared', count: 2 });
    expect(richRes.notes).toContainEqual({ kind: 'unsupported-auth', name: 'aws-sigv4' });
    expect(richRes.notes).toContainEqual({ kind: 'unknown-option', name: '--create-dirs' });
    expect(richRes.notes).toContainEqual({ kind: 'unknown-option', name: '--variable' });
    expect(richRes.notes).toContainEqual({ kind: 'unknown-option', name: '--expand-header' });
    expect(richRes.notes).toContainEqual({ kind: 'unknown-option', name: '--expand-url' });

    // --create-dirs takes NO value, so the next token must still be treated as the URL.
    const createDirsRes = parseCurl('curl --create-dirs https://a.test/created');
    expect(createDirsRes.ok).toBe(true);
    if (createDirsRes.ok) {
      expect(createDirsRes.request.url).toBe('https://a.test/created');
    }
  });

  it('returns ok: false cleanly for invalid, unclosed, non-curl, or oversized input', () => {
    expect(parseCurl('').ok).toBe(false);
    expect(parseCurl('wget https://example.com').ok).toBe(false);
    expect(parseCurl('curl').ok).toBe(false);
    expect(parseCurl("curl 'https://example.com").ok).toBe(false);
    expect(parseCurl('curl "https://example.com').ok).toBe(false);
    expect(parseCurl('curl ' + 'a'.repeat(MAX_IMPORT_BYTES + 1)).ok).toBe(false);
  });
});
