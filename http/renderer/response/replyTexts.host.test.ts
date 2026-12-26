import { describe, expect, it } from 'vitest';
import { failureHint, formatDuration, statusColor, suggestedFileName } from './replyTexts';

describe('what the response pane says', () => {
  it('gives a time in the unit it is read in', () => {
    expect([12.4, 999, 1234, 34_567, 125_000].map(formatDuration)).toEqual([
      '12 ms',
      '999 ms',
      '1.23 s',
      '34.6 s',
      '2 min 5 s'
    ]);
  });

  it('colours a status by its kind', () => {
    expect([101, 204, 304, 404, 500].map(statusColor)).toEqual([
      'text-text-secondary',
      'text-status-success',
      'text-status-warning',
      'text-status-error',
      'text-status-error'
    ]);
  });

  it('says what to try after a failure', () => {
    expect(failureHint('The certificate of a.test has expired.')).toContain('environment');
    for (const message of [
      'a.test asks for a client certificate.',
      'a.test refused the client certificate.'
    ]) {
      expect(failureHint(message)).toContain('under Network');
      expect(failureHint(message)).not.toContain('turn off');
    }
    expect(failureHint('Nothing accepts connections at a.test.')).toContain('port');
    expect(failureHint('No address was found for a.test. Check the name.')).toBeUndefined();
  });

  it.each([
    [{ url: 'https://a.test/x', disposition: 'attachment; filename="../a b.zip"' }, 'a b.zip'],
    [
      { url: 'https://a.test/x', disposition: 'attachment; filename=plain.csv; size=1' },
      'plain.csv'
    ],
    [{ url: 'https://a.test/files/photo.png?size=2#top' }, 'photo.png'],
    [{ url: '{{baseUrl}}/users', contentType: 'application/json; charset=utf-8' }, 'users.json'],
    [{ url: '{{baseUrl}}/users/{{id}}', contentType: 'image/png' }, 'reply.png'],
    [{ url: 'https://a.test' }, 'reply'],
    [
      { url: 'https://a.test/x', disposition: 'attachment; x-filename=no.bin; filename=yes.bin' },
      'yes.bin'
    ],
    [
      {
        url: 'https://a.test/x',
        disposition: `attachment; filename="na_ve.txt"; filename*=UTF-8''na%C3%AFve%20one.txt`
      },
      'naïve one.txt'
    ],
    [
      { url: 'https://a.test/x', disposition: `attachment; filename=a.txt; filename*=UTF-8''%E9` },
      'a.txt'
    ],
    [{ url: 'https://a.test/b.zip', disposition: 'attachment; filename=".."' }, 'b.zip'],
    [{ url: 'https://a.test/files/..' }, 'reply'],
    [{ url: 'https://a.test/a\\b.txt' }, 'b.txt']
  ])('names the file of %o', (from, name) => {
    expect(suggestedFileName(from)).toBe(name);
  });
});
