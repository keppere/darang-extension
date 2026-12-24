// @vitest-environment happy-dom
import type { ComponentType } from 'react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@renderer/bridge/api', () => ({ api: { on: () => () => {} }, invoke: vi.fn() }));

import type { DbDraft, DialogContext, SectionProps } from '@host/renderer/connectionDialog';
import { mongoConnectionUi } from './connection';

const ctx: DialogContext = {
  isNew: true,
  createItem: vi.fn(),
  askPassword: vi.fn(),
  askInDialog: vi.fn(),
  cache: { get: () => undefined, set: vi.fn() }
};

let draft: DbDraft;

function Form({
  Section,
  initial
}: {
  Section: ComponentType<SectionProps<DbDraft>>;
  initial: DbDraft;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Section
      draft={value}
      patch={change => {
        draft = { ...value, ...change };
        setValue(draft);
      }}
      errors={{}}
      identity={{ name: 'mongo', environment: 'development', color: '' }}
      ctx={ctx}
    />
  );
}

function show(sectionId: string, overrides: Partial<DbDraft> = {}) {
  const section = mongoConnectionUi.sections.find(({ id }) => id === sectionId);
  if (!section) throw new Error(`Missing section "${sectionId}"`);
  draft = {
    dialect: 'mongodb',
    host: 'db.example.com',
    port: 27017,
    user: '',
    filePath: '',
    sslConfig: { mode: 'disable' },
    ...overrides
  };
  render(
    <StrictMode>
      <Form Section={section.Component} initial={draft} />
    </StrictMode>
  );
}

afterEach(cleanup);

describe('MongoDB connection form', () => {
  it('asks for more servers only in the several mode, and drops the port for a DNS name', () => {
    show('connection');
    expect(screen.getByLabelText('Port')).toBeTruthy();
    expect(screen.queryByLabelText('More servers')).toBeNull();

    fireEvent.click(screen.getByText('Several servers'));
    fireEvent.change(screen.getByLabelText('More servers'), { target: { value: 'b:0' } });
    expect(draft.mongoOptions).toEqual({ servers: 'several', seeds: 'b:0' });
    expect(screen.getByText('"b:0" is not a server. Write it as host:port.')).toBeTruthy();

    fireEvent.click(screen.getByText('DNS name (SRV)'));
    expect(screen.queryByLabelText('Port')).toBeNull();

    fireEvent.click(screen.getByText('One server'));
    expect(draft.mongoOptions?.servers).toBeUndefined();
  });

  it('has no user or password for an X.509 sign-in, and says where the certificate goes', () => {
    show('connection', { mongoOptions: { authMechanism: 'MONGODB-X509' } });
    expect(screen.queryByLabelText('User')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByLabelText('Authentication database')).toBeNull();
    expect(screen.getByText(/The client certificate is the sign-in/)).toBeTruthy();
  });

  it('refuses a sign-in method it does not support by name', () => {
    show('connection', { mongoOptions: { authMechanism: 'GSSAPI' } });
    expect(
      screen.getByText('Kerberos (GSSAPI) sign-in is not supported. Choose another method.')
    ).toBeTruthy();
  });

  it('names what a pasted URI had and the connection leaves out', () => {
    show('connection', { mongoOptions: { ignoredUriOptions: ['tlsInsecure', 'proxyHost'] } });
    expect(screen.getByText('Left out of the pasted URI: tlsInsecure, proxyHost.')).toBeTruthy();
  });

  it('asks for the key passphrase, hidden, once there is a client certificate', () => {
    show('security', { sslConfig: { mode: 'verify-full' } });
    expect(screen.queryByLabelText('Client key passphrase')).toBeNull();
    cleanup();
    show('security', { sslConfig: { mode: 'verify-full', clientCertPath: '/me.pem' } });
    const field = screen.getByLabelText('Client key passphrase');
    expect(field.getAttribute('type')).toBe('password');
    fireEvent.change(field, { target: { value: 'open' } });
    expect(draft.mongoOptions).toEqual({ tlsKeyPassphrase: 'open' });
  });

  it('switches read-only on, and says which connection options are not used', () => {
    show('advanced');
    fireEvent.click(screen.getByTestId('mongo-readonly-toggle'));
    expect(draft.mongoOptions).toEqual({ readOnly: true });
    fireEvent.change(screen.getByLabelText('Connection options'), {
      target: { value: 'w=1&tlsInsecure=true' }
    });
    expect(draft.mongoOptions).toEqual({ readOnly: true, uriOptions: 'w=1&tlsInsecure=true' });
    expect(screen.getByText('Not used: tlsInsecure.')).toBeTruthy();
  });

  it('asks before dangerous commands until that is switched off', () => {
    show('advanced');
    const toggle = screen.getByTestId('mongo-confirm-toggle');
    expect(toggle.hasAttribute('data-checked')).toBe(true);
    fireEvent.click(toggle);
    expect(draft.mongoOptions).toEqual({ confirmDangerous: false });
  });
});
