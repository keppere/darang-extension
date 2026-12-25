import { describe, expect, it } from 'vitest';
import type { HttpAuth, HttpField } from './collection.types';
import { emptyCollection } from './collectionDocument';
import { addFolder, addRequest } from './collectionEdits';
import {
  gateCredential,
  gateHeader,
  headerToSave,
  ownSignIn,
  setSignIn,
  signInToSave,
  takeUrlLogin
} from './credentialFields';

const header = (name: string, value: string): HttpField => ({ id: 'h', name, value });

describe('what is held back', () => {
  it('is a credential itself, not a reference to one', () => {
    expect(gateCredential('hunter2')).toEqual({ saved: '', held: 'hunter2' });
    expect(gateCredential('{{prefix}}x')).toEqual({ saved: '', held: '{{prefix}}x' });
    expect(gateCredential('{{apiToken}}')).toEqual({ saved: '{{apiToken}}' });
    expect(gateCredential('')).toEqual({ saved: '' });
  });

  it('depends on the name of a header', () => {
    expect(gateHeader(header('Authorization', 'Bearer abc'))).toEqual({
      saved: header('Authorization', ''),
      held: 'Bearer abc'
    });
    for (const fine of [
      header('Authorization', 'Bearer {{token}}'),
      header('Accept', 'text/plain'),
      header('X-Api-Key', '')
    ]) {
      expect(gateHeader(fine)).toEqual({ saved: fine });
    }
  });
});

describe('what is saved instead', () => {
  const basic: HttpAuth = { kind: 'basic', username: 'sk_live_abcdefghijklmnop', password: '' };

  it('names the secret after its field, and takes the name it was given', () => {
    const { secrets, template } = signInToSave({ kind: 'bearer', token: '' }, 'abc');
    expect(secrets).toEqual([{ name: 'bearerToken', value: 'abc' }]);
    expect(template(['bearerToken_4'])).toBe('{{bearerToken_4}}');
    expect(signInToSave(basic, 'pw').secrets).toEqual([{ name: 'basicPassword', value: 'pw' }]);
  });

  it('keeps the references beside it apart from the new secret', () => {
    const { secrets, template } = signInToSave({ kind: 'bearer', token: '' }, '{{bearerToken}}abc');
    expect(secrets).toEqual([{ name: 'bearerToken_2', value: 'abc' }]);
    expect(template(['bearerToken_7'])).toBe('{{bearerToken}}{{bearerToken_7}}');
  });

  it('leaves the word before a token and the names of cookies readable', () => {
    const bearer = headerToSave(header('Authorization', 'Bearer abc'));
    expect(bearer.secrets.map(({ value }) => value)).toEqual(['abc']);
    expect(bearer.template(['t'])).toBe('Bearer {{t}}');
    const cookies = headerToSave(header('Cookie', 'sid=1; theme={{theme}}; csrf=2'));
    expect(cookies.secrets.map(({ value }) => value)).toEqual(['1', '2']);
    expect(cookies.template(['a', 'b'])).toBe('sid={{a}}; theme={{theme}}; csrf={{b}}');
  });
});

it('says a sign-in on the collection, a folder or a request', () => {
  const collection = addRequest(addFolder(emptyCollection(), { id: 'f', name: 'F' }), {
    id: 'r',
    name: 'R'
  });
  const auth: HttpAuth = { kind: 'bearer', token: '{{t}}' };
  for (const itemId of [undefined, 'f', 'r']) {
    const changed = setSignIn(collection, itemId, auth);
    expect(ownSignIn(changed, itemId)).toEqual(auth);
    expect([undefined, 'f', 'r'].filter(id => ownSignIn(changed, id))).toEqual([itemId]);
  }
});

it('takes the login out of a URL', () => {
  expect(takeUrlLogin('https://me:p%40ss@h.test/a?b=c:d@e')).toEqual({
    url: 'https://h.test/a?b=c:d@e',
    username: 'me',
    password: 'p@ss'
  });
  expect(takeUrlLogin('https://me:100%@h.test')?.password).toBe('100%');
  expect(takeUrlLogin('https://me:{{pw}}@h.test')?.password).toBe('{{pw}}');
  for (const url of ['https://sk_live_1@h.test/v1', 'https://sk_live_1:@h.test/v1']) {
    expect(takeUrlLogin(url)).toEqual({
      url: 'https://h.test/v1',
      username: 'sk_live_1',
      password: ''
    });
  }
  for (const url of ['https://h.test:80/a@b', 'https://me:p', '/a:b@c']) {
    expect(takeUrlLogin(url)).toBeUndefined();
  }
});
