import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_ITEMS } from './bounds';
import { readEnvironmentJson } from './readEnvironmentJson';

describe('readEnvironmentJson', () => {
  it('separates variables and secrets, handles disabled flags and deduplicates secret names', () => {
    const doc = {
      name: 'Staging',
      values: [
        { key: 'baseUrl', value: 'https://staging.example.com', enabled: true, type: 'default' },
        { key: 'debug', value: '1', enabled: false, type: 'default' },
        { key: 'apiToken', value: 'tok-1', enabled: true, type: 'secret' },
        { key: 'apiToken', value: 'tok-1', enabled: true, type: 'secret' },
        { key: 'apiToken', value: 'tok-2', enabled: true, type: 'secret' },
        { key: 'oldSecret', value: 'gone', enabled: false, type: 'secret' }
      ]
    };

    const result = readEnvironmentJson(JSON.stringify(doc));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.environment.name).toBe('Staging');
    expect(
      result.environment.variables.map(({ name, value, enabled }) => ({ name, value, enabled }))
    ).toEqual([
      { name: 'baseUrl', value: 'https://staging.example.com', enabled: undefined },
      { name: 'debug', value: '1', enabled: false }
    ]);
    expect(result.secrets).toEqual([
      { name: 'apiToken', value: 'tok-1' },
      { name: 'apiToken_2', value: 'tok-2' }
    ]);
    expect(result.notes).toEqual([{ kind: 'disabled-secrets-skipped', count: 1 }]);
  });

  it('rejects malformed, wrong-shape, or oversized environment JSON', () => {
    expect(readEnvironmentJson('not json').ok).toBe(false);
    expect(readEnvironmentJson('{"name":"x"}').ok).toBe(false);
    const tooMany = {
      name: 'Big',
      values: Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => ({
        key: `k${i}`,
        value: 'v',
        enabled: true
      }))
    };
    expect(readEnvironmentJson(JSON.stringify(tooMany)).ok).toBe(false);
  });

  it('keeps __proto__ keys harmless', () => {
    const raw =
      '{"name":"Safe","values":[{"key":"__proto__","value":"x","type":"secret","enabled":true},{"key":"constructor","value":"y","enabled":true}]}';
    const result = readEnvironmentJson(raw);
    expect(result.ok).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
