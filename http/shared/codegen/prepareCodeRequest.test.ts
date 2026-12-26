import { describe, expect, it } from 'vitest';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { exportNoteText } from '@ext/http/shared/transfer/importResult';
import { writeCurl } from '@ext/http/shared/transfer/writeCurl';
import { prepareCodeRequest } from './prepareCodeRequest';

const base = (overrides: Partial<HttpRequestTemplate> = {}): HttpRequestTemplate => ({
  method: 'GET',
  url: 'https://api.example.com/items',
  params: [],
  headers: [],
  ...overrides
});

describe('prepareCodeRequest', () => {
  it('keeps {{references}} intact, appends enabled query params, and omits disabled fields', () => {
    const result = prepareCodeRequest(
      base({
        url: 'https://api.example.com/{{version}}/items#top',
        params: [
          { id: 'p1', name: 'q', value: '{{query}}' },
          { id: 'p2', name: 'skip', value: '1', enabled: false },
          { id: 'p3', name: 'space key', value: 'a & b' }
        ],
        headers: [
          { id: 'h1', name: 'X-On', value: '1' },
          { id: 'h2', name: 'X-Off', value: '2', enabled: false }
        ]
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.url).toBe(
      'https://api.example.com/{{version}}/items?q={{query}}&space%20key=a%20%26%20b#top'
    );
    expect(result.request.headers).toEqual([{ name: 'X-On', value: '1' }]);
    expect(result.notes).toEqual([]);
  });

  it('drops user Content-Type on multipart and keeps user Content-Type on form and json', () => {
    const multipart = prepareCodeRequest(
      base({
        method: 'POST',
        headers: [{ id: 'h1', name: 'Content-Type', value: 'multipart/form-data; boundary=bad' }],
        body: {
          kind: 'multipart',
          parts: [
            { kind: 'text', id: 'm1', name: 'a', value: '1' },
            { kind: 'file', id: 'm2', name: 'doc', path: '/etc/shadow', contentType: 'text/plain' }
          ]
        }
      })
    );
    expect(multipart.ok).toBe(true);
    if (!multipart.ok) return;
    expect(multipart.request.headers).toEqual([]);
    expect(multipart.request.body).toEqual({
      kind: 'multipart',
      parts: [
        { kind: 'text', name: 'a', value: '1' },
        { kind: 'file', name: 'doc', contentType: 'text/plain' }
      ]
    });

    const form = prepareCodeRequest(
      base({
        method: 'POST',
        headers: [
          {
            id: 'h1',
            name: 'Content-Type',
            value: 'application/x-www-form-urlencoded; charset=utf-8'
          }
        ],
        body: { kind: 'form', fields: [{ id: 'f1', name: 'a', value: '1' }] }
      })
    );
    expect(form.ok).toBe(true);
    if (!form.ok) return;
    expect(form.request.headers).toEqual([
      { name: 'Content-Type', value: 'application/x-www-form-urlencoded; charset=utf-8' }
    ]);
    expect(form.request.hasUserContentType).toBe(true);

    const json = prepareCodeRequest(
      base({
        method: 'POST',
        headers: [{ id: 'h1', name: 'Content-Type', value: 'application/merge-patch+json' }],
        body: { kind: 'json', text: '{}' }
      })
    );
    expect(json.ok).toBe(true);
    if (!json.ok) return;
    expect(json.request.headers).toEqual([
      { name: 'Content-Type', value: 'application/merge-patch+json' }
    ]);
  });

  it('matches writeCurl on validation errors and notes', () => {
    const invalidInputs: HttpRequestTemplate[] = [
      base({ url: 'file:///etc/passwd' }),
      base({ method: 'GET\r\nEvil: 1' }),
      base({ method: 'BAD METHOD' }),
      base({ headers: [{ id: 'h1', name: 'X-Test', value: 'a\r\nb' }] }),
      base({ auth: { kind: 'basic', username: 'u\n1', password: 'p' } }),
      base({ auth: { kind: 'bearer', token: 't\0k' } })
    ];
    for (const req of invalidInputs) {
      expect(prepareCodeRequest(req).ok).toBe(false);
      expect(writeCurl(req).ok).toBe(false);
    }

    const withNotes = base({
      headers: [{ id: 'h1', name: 'Bad Name', value: '1' }],
      auth: {
        kind: 'oauth2',
        grant: 'client-credentials',
        authorizationUrl: '',
        tokenUrl: 'https://auth.example.com/token',
        clientId: 'id',
        clientSecret: '{{secret}}',
        scope: ''
      },
      body: { kind: 'unsupported', original: { kind: 'x' } }
    });
    const prepared = prepareCodeRequest(withNotes);
    const curl = writeCurl(withNotes);
    expect(prepared.ok).toBe(true);
    expect(curl.ok).toBe(true);
    if (!prepared.ok || !curl.ok) return;
    expect(prepared.notes).toEqual(curl.notes);

    expect(exportNoteText({ kind: 'restricted-header-omitted', name: 'Host' })).toBe(
      'Omitted header "Host" because that program\'s HTTP library refuses to set it.'
    );
  });

  it('treats empty bodies as present and drops timeout <= 0 or non-finite', () => {
    const emptyText = prepareCodeRequest(
      base({ method: 'POST', body: { kind: 'text', text: '' }, settings: { timeoutMs: 0 } })
    );
    expect(emptyText.ok).toBe(true);
    if (!emptyText.ok) return;
    expect(emptyText.request.body).toEqual({ kind: 'text', text: '' });
    expect(emptyText.request.timeoutMs).toBeUndefined();

    const emptyJson = prepareCodeRequest(
      base({ method: 'POST', body: { kind: 'json', text: '' }, settings: { timeoutMs: -5 } })
    );
    expect(emptyJson.ok).toBe(true);
    if (!emptyJson.ok) return;
    expect(emptyJson.request.body).toEqual({ kind: 'text', text: '' });
    expect(emptyJson.request.headers).toEqual([
      { name: 'Content-Type', value: 'application/json' }
    ]);
    expect(emptyJson.request.timeoutMs).toBeUndefined();

    const emptyForm = prepareCodeRequest(
      base({
        method: 'POST',
        body: { kind: 'form', fields: [] },
        settings: { timeoutMs: Number.NaN }
      })
    );
    expect(emptyForm.ok).toBe(true);
    if (!emptyForm.ok) return;
    expect(emptyForm.request.body).toEqual({ kind: 'form', fields: [] });
    expect(emptyForm.request.timeoutMs).toBeUndefined();
  });

  it('lets a user Authorization header override basic or bearer sign-in', () => {
    const result = prepareCodeRequest(
      base({
        headers: [{ id: 'h1', name: 'Authorization', value: 'Custom 123' }],
        auth: { kind: 'basic', username: 'user:colon', password: 'pw' }
      })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.basicAuth).toBeUndefined();
    expect(result.request.headers).toEqual([{ name: 'Authorization', value: 'Custom 123' }]);
    expect(result.notes).toEqual([]);
  });
});
