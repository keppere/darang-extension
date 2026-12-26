import { describe, expect, it } from 'vitest';
import type { HttpAuth } from './collection.types';
import { usedSignIn } from './signIn';

const key = (name: string): HttpAuth => ({
  kind: 'api-key',
  placement: 'header',
  name,
  value: '{{key}}'
});
const row = (name: string, enabled?: false) => ({ id: 'h', name, value: '', enabled });

describe('usedSignIn', () => {
  it('is replaced by a header of the same name that is on', () => {
    expect(usedSignIn({ auth: key('X-Key'), headers: [row(' x-key ')] })).toBeUndefined();
    expect(usedSignIn({ auth: key('X-Key'), headers: [row('X-Key', false)] })).toEqual(
      key('X-Key')
    );
  });

  it('is not replaced by a new, empty row while its own name is empty', () => {
    expect(usedSignIn({ auth: key(''), headers: [row('')] })).toEqual(key(''));
    expect(usedSignIn({ auth: key(' '), headers: [row('')] })).toEqual(key(' '));
  });
});
