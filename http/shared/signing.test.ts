import { describe, expect, it } from 'vitest';
import { credentialOf, signInToSave, withCredential } from './credentialFields';
import { parseEnvironment } from './environment';
import { fillSigning, type SigningAuth } from './signing';
import { createVariableScope } from './variables';

const parsed = parseEnvironment({
  baseUrl: 'https://a.test',
  secrets: [
    { id: 's1', name: 'key', value: ' secret-key \n' },
    { id: 's2', name: 'token', value: 'session' }
  ]
});
if (!parsed.ok) throw new Error(parsed.reason);
const scope = createVariableScope({ environment: parsed.environment });

const AWS: SigningAuth = {
  kind: 'aws',
  accessKeyId: 'AKID',
  secretAccessKey: '{{key}}',
  sessionToken: '{{token}}',
  region: 'eu-central-1',
  service: 's3'
};

describe('fillSigning', () => {
  it('fills in the fields and names the secrets among them', () => {
    expect(fillSigning(AWS, scope)).toEqual({
      ok: true,
      value: {
        signer: { ...AWS, secretAccessKey: 'secret-key', sessionToken: 'session' },
        secrets: ['key', 'token']
      }
    });
  });

  it('says which field is missing, and which variable has no value', () => {
    expect(fillSigning({ ...AWS, region: ' ' }, scope)).toEqual({
      ok: false,
      problems: [{ kind: 'sign-in-incomplete', missing: 'region' }]
    });
    expect(fillSigning({ ...AWS, service: '{{nope}}' }, scope)).toMatchObject({
      ok: false,
      problems: [{ kind: 'unknown-variable', name: 'nope' }]
    });
    const blank = createVariableScope({
      collection: { variables: [{ id: 'b', name: 'blank', value: ' ' }] }
    });
    const auth = { ...AWS, secretAccessKey: 'k', sessionToken: '', region: '{{blank}}' };
    expect(fillSigning(auth, blank)).toEqual({
      ok: false,
      problems: [{ kind: 'sign-in-incomplete', missing: 'region' }]
    });
  });
});

describe('a sign-in with two credentials', () => {
  it('makes a secret of the one that was typed, and leaves the other', () => {
    const { secrets, template } = signInToSave(AWS, 'typed-session', 'sign-in-token');
    expect(secrets.map(({ value }) => value)).toEqual(['typed-session']);
    const saved = withCredential(AWS, template(['awsSession']), 'sign-in-token');
    expect(credentialOf(saved, 'sign-in-token')).toBe('{{awsSession}}');
    expect(credentialOf(saved)).toBe('{{key}}');
  });
});
