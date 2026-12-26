import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';

export interface SampleCase {
  id: string;
  label: string;
  request: HttpRequestTemplate;
  /** File content written at `path/to/file` inside the test working directory. */
  fileBytes?: string;
}

/** Requests covering body kinds, sign-ins, headers, redirects, timeouts and nasty strings. */
export function buildSampleCases(baseUrl: string): SampleCase[] {
  return [
    {
      id: '01-get-query-params',
      label: 'GET with query params and redirects off',
      request: {
        method: 'GET',
        url: `${baseUrl}/items`,
        params: [
          { id: 'p1', name: 'page', value: '2' },
          { id: 'p2', name: 'filter', value: 'a & b = c' },
          { id: 'p3', name: 'disabled', value: 'skip', enabled: false }
        ],
        headers: [{ id: 'h1', name: 'X-Trace', value: 'trace-123' }],
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '02-post-json-multiline',
      label: 'POST multi-line JSON body with bearer auth',
      request: {
        method: 'POST',
        url: `${baseUrl}/notes`,
        params: [],
        headers: [{ id: 'h1', name: 'X-Client', value: 'darang' }],
        body: { kind: 'json', text: '{\n  "title": "hello",\n  "count": 3\n}' },
        auth: { kind: 'bearer', token: 'tok_abc_123' },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '03-post-json-nasty-unicode',
      label: 'POST JSON with quotes, backslashes, interpolation markers and emoji',
      request: {
        method: 'POST',
        url: `${baseUrl}/nasty`,
        params: [],
        headers: [],
        body: {
          kind: 'json',
          text: '{"msg":"it\'s ${nope} #{no} %s {0} `x` \\"q\\" \\\\b","emoji":"😀 café","sep":"a\u2028b"}'
        },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '04-post-text-empty',
      label: 'POST empty text body with explicit content type',
      request: {
        method: 'POST',
        url: `${baseUrl}/empty`,
        params: [],
        headers: [],
        body: { kind: 'text', text: '', contentType: 'text/plain' },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '05-put-text-non-latin1',
      label: 'PUT non-Latin-1 text body',
      request: {
        method: 'PUT',
        url: `${baseUrl}/unicode`,
        params: [],
        headers: [],
        body: { kind: 'text', text: 'héllo 日本語 🚀', contentType: 'text/plain; charset=utf-8' },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '06-post-form-urlencoded',
      label: 'POST form urlencoded with repeated and special fields',
      request: {
        method: 'POST',
        url: `${baseUrl}/form`,
        params: [],
        headers: [],
        body: {
          kind: 'form',
          fields: [
            { id: 'f1', name: 'greeting', value: 'hello world & friends' },
            { id: 'f2', name: 'tag', value: 'alpha' },
            { id: 'f3', name: 'tag', value: 'beta' },
            { id: 'f4', name: 'skip', value: 'no', enabled: false }
          ]
        },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '07-post-multipart-text-and-file',
      label: 'POST multipart with text, typed text and file part',
      request: {
        method: 'POST',
        url: `${baseUrl}/upload`,
        params: [],
        headers: [{ id: 'h1', name: 'Content-Type', value: 'multipart/form-data; boundary=wrong' }],
        body: {
          kind: 'multipart',
          parts: [
            { kind: 'text', id: 'm1', name: 'title', value: 'report café' },
            {
              kind: 'text',
              id: 'm2',
              name: 'meta',
              value: '{"ok":true}',
              contentType: 'application/json'
            },
            {
              kind: 'file',
              id: 'm3',
              name: 'attachment',
              path: '/secret/local/report.txt',
              contentType: 'text/plain'
            }
          ]
        },
        settings: { followRedirects: false, timeoutMs: 5000 }
      },
      fileBytes: 'hello from file\n'
    },
    {
      id: '08-put-raw-file',
      label: 'PUT raw file body',
      request: {
        method: 'PUT',
        url: `${baseUrl}/blob`,
        params: [],
        headers: [],
        body: {
          kind: 'file',
          path: '/secret/local/blob.bin',
          contentType: 'application/octet-stream'
        },
        settings: { followRedirects: false, timeoutMs: 5000 }
      },
      fileBytes: 'raw-binary-payload-0123'
    },
    {
      id: '09-get-basic-and-repeated-headers',
      label: 'GET with Basic auth and repeated header names',
      request: {
        method: 'GET',
        url: `${baseUrl}/auth-basic`,
        params: [],
        headers: [
          { id: 'h1', name: 'X-Tag', value: 'one' },
          { id: 'h2', name: 'X-Tag', value: 'two' }
        ],
        auth: { kind: 'basic', username: 'alice', password: 'p@ss:word' },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '10-get-api-key-query-no-redirect',
      label: 'GET with api-key in query hitting a redirect endpoint',
      request: {
        method: 'GET',
        url: `${baseUrl}/redirect`,
        params: [],
        headers: [],
        auth: { kind: 'api-key', placement: 'query', name: 'api_key', value: 'k_123' },
        settings: { followRedirects: false, timeoutMs: 5000 }
      }
    },
    {
      id: '11-get-follows-redirect',
      label: 'GET that follows a redirect when nothing is said about them',
      request: { method: 'GET', url: `${baseUrl}/redirect`, params: [], headers: [] }
    }
  ];
}
