// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpAuth } from '@ext/http/shared/collection.types';
import { SignInFields } from './SignInFields';
import { SignInKindSelect } from './SignInKindSelect';
import { changeSignInKind } from './signInKinds';

function Editor({ initial, onAuth }: { initial: HttpAuth; onAuth: (auth: HttpAuth) => void }) {
  const [auth, setAuth] = useState(initial);
  const change = (next: HttpAuth) => {
    setAuth(next);
    onAuth(next);
  };
  return (
    <>
      <SignInKindSelect auth={auth} onChange={change} />
      <SignInFields auth={auth} onChange={change} onCredentialChange={() => undefined} />
    </>
  );
}

afterEach(cleanup);

describe('SignInFields', () => {
  it('edits a JWT: a private key instead of a secret, and a lifetime that can be left out', () => {
    const onAuth = vi.fn();
    const initial = changeSignInKind({ kind: 'bearer', token: '{{key}}' }, 'jwt');
    render(
      <StrictMode>
        <Editor initial={initial} onAuth={onAuth} />
      </StrictMode>
    );
    expect(screen.getByLabelText<HTMLInputElement>('Shared secret').value).toBe('{{key}}');
    fireEvent.change(screen.getByLabelText('Valid for (seconds)'), { target: { value: '' } });
    expect(onAuth).toHaveBeenLastCalledWith(
      expect.objectContaining({ lifetimeSeconds: undefined })
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>('Claims').value).toBe('{}');
  });

  it('marks claims of a JWT that are no JSON, unless a variable is in them', () => {
    render(
      <StrictMode>
        <Editor initial={changeSignInKind({ kind: 'none' }, 'jwt')} onAuth={() => undefined} />
      </StrictMode>
    );
    const claims = screen.getByLabelText('Claims');
    const type = (value: string) => fireEvent.change(claims, { target: { value } });
    type('{"sub": }');
    expect(screen.getByText('The JWT claims are not valid JSON.')).toBeTruthy();
    type('[1]');
    expect(screen.getByText('The JWT claims are not a JSON object.')).toBeTruthy();
    type('{"sub": {{id}}}');
    expect(screen.queryByText(/The JWT claims are/)).toBeNull();
    type('{"sub": 1}');
    expect(screen.queryByText(/The JWT claims are/)).toBeNull();
    fireEvent.change(screen.getByLabelText('More header fields'), { target: { value: '{' } });
    expect(screen.getByText('The JWT header is not valid JSON.')).toBeTruthy();
  });

  it('keeps the password on the way from Digest to NTLM, and asks for a domain', () => {
    const onAuth = vi.fn();
    const digest = { kind: 'digest', username: 'ada', password: '{{key}}' } as const;
    render(
      <StrictMode>
        <Editor initial={changeSignInKind(digest, 'ntlm')} onAuth={onAuth} />
      </StrictMode>
    );
    fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'EXAMPLE' } });
    expect(onAuth).toHaveBeenLastCalledWith({
      kind: 'ntlm',
      username: '',
      password: '{{key}}',
      domain: 'EXAMPLE'
    });
  });

  it('tells the two credentials of an AWS sign-in apart', () => {
    const onCredentialChange = vi.fn();
    render(
      <StrictMode>
        <SignInFields
          auth={changeSignInKind({ kind: 'none' }, 'aws')}
          typed={{ 'sign-in-token': 'typed' }}
          onChange={() => undefined}
          onCredentialChange={onCredentialChange}
          credentialNote={field => <span>note of {field}</span>}
        />
      </StrictMode>
    );
    const token = screen.getByLabelText<HTMLInputElement>('Session token (of a temporary key)');
    expect(token.value).toBe('typed');
    expect(token.type).toBe('password');
    fireEvent.change(screen.getByLabelText('Secret access key'), { target: { value: 'k' } });
    expect(onCredentialChange).toHaveBeenCalledWith('sign-in', 'k');
    fireEvent.change(token, { target: { value: 't' } });
    expect(onCredentialChange).toHaveBeenLastCalledWith('sign-in-token', 't');
  });
});
