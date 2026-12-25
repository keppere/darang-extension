import { describe, expect, it } from 'vitest';
import { DEFAULT_NETWORK } from '@ext/http/shared/environment';
import { environmentProblems } from '@ext/http/shared/environmentRules';
import { networkFormOf } from '@ext/http/shared/networkForm';
import { environmentToSave } from './environmentToSave';

const variable = (name: string, value = 'v', enabled?: boolean) => ({
  id: `${name}-${value}`,
  name,
  value,
  ...(enabled === undefined ? {} : { enabled })
});

describe('environmentToSave', () => {
  it('makes something that can be saved out of everything that cannot', () => {
    const saved = environmentToSave({
      variables: [
        variable('baseUrl', 'https://{{host}}/v1'),
        variable('host', 'old.example'),
        variable(' host ', 'a.example'),
        variable('$uuid'),
        variable('', ''),
        variable('token', 'x'),
        variable('a{b')
      ],
      secrets: [
        { name: 'token', value: 's0' },
        { name: ' token ', value: 's1' },
        { name: '$x', value: 's3' },
        { name: 'empty', value: '' },
        { name: 'baseUrl', value: 's2' }
      ]
    });
    expect(saved.baseUrl).toBe('https://{{host}}/v1');
    expect(saved.variables.map(({ name, value, enabled }) => [name, value, enabled])).toEqual([
      ['host', 'old.example', false],
      ['host', 'a.example', undefined],
      ['token', 'x', false]
    ]);
    expect(saved.secrets).toEqual([{ name: 'token', value: 's1' }]);
    expect(saved.notes).toEqual([
      'Left out the secret "baseUrl": Darang uses that name itself.',
      'Left out 1 secret without a name that can be used in {{…}}.',
      'Left out 2 variables without a name that can be used in {{…}}.',
      'Turned off 2 variables whose name is used more than once.'
    ]);
    const secrets = saved.secrets.map(({ name }) => ({ id: name, name }));
    const network = networkFormOf(DEFAULT_NETWORK);
    expect(environmentProblems({ ...saved, secrets, allowedOrigins: [], network })).toEqual([]);
  });

  it('leaves out a base URL that cannot be used, and does not quote it', () => {
    const { baseUrl, notes } = environmentToSave({
      variables: [variable('baseUrl', 'https://me:hunter2@a.example')],
      secrets: []
    });
    expect(baseUrl).toBe('');
    expect(notes).toEqual([expect.stringContaining('Left out the base URL')]);
    expect(notes.join()).not.toContain('hunter2');
  });

  it('ignores a base URL that is off, and prefers a server the file names', () => {
    const variables = [variable('baseUrl', 'https://a.example', false)];
    expect(environmentToSave({ variables, secrets: [] })).toMatchObject({ baseUrl: '', notes: [] });
    const baseUrl = 'https://b.example';
    expect(environmentToSave({ baseUrl, variables, secrets: [] }).baseUrl).toBe(baseUrl);
  });
});
