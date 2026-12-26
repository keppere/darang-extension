import { describe, expect, it } from 'vitest';
import { checkHeader } from './headers';
import { HEADER_NAMES, headerValuesOf } from './headerSuggestions';
import { plainText } from './markedText';

describe('the headers that are offered', () => {
  it('can all be sent, with every value they have', () => {
    for (const name of HEADER_NAMES) {
      for (const value of ['', ...headerValuesOf(name)]) {
        expect(checkHeader({ name, value: plainText(value) })).toMatchObject({ ok: true });
      }
    }
  });

  it('are listed by name, each once', () => {
    const lower = HEADER_NAMES.map(name => name.toLowerCase());
    expect(lower).toEqual([...new Set(lower)].sort());
    for (const name of HEADER_NAMES) {
      expect(headerValuesOf(name)).toEqual([...new Set(headerValuesOf(name))]);
    }
  });

  it('have values where these are always the same few, in any case of the name', () => {
    expect(headerValuesOf(' content-type ')).toContain('application/json');
    expect(headerValuesOf('Prefer')).toContain('return=minimal');
    for (const name of ['Authorization', 'X-Api-Key', 'Idempotency-Key', 'X-Acme', 'constructor']) {
      expect(headerValuesOf(name)).toEqual([]);
    }
  });
});
