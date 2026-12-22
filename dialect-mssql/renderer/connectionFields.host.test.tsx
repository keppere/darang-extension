// @vitest-environment happy-dom
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: vi.fn(),
  extensionIpcAvailable: () => false,
  onExtensionEvent: () => () => {},
  onExtensionPort: () => () => {}
}));
vi.mock('@renderer/bridge/api', () => ({ api: { on: () => () => {} }, invoke: vi.fn() }));

import type { DbDraft, DialogContext, SectionProps } from '@host/renderer/connectionDialog';
import { mssqlConnectionUi } from './connection';

const ctx: DialogContext = {
  isNew: true,
  createItem: vi.fn(),
  askPassword: vi.fn(),
  askInDialog: vi.fn(),
  cache: { get: () => undefined, set: vi.fn() }
};
const identity = { name: 'sql', environment: 'development' as const, color: '' };

let draft: DbDraft;

function getSection(id: string): ComponentType<SectionProps<DbDraft>> {
  const section = mssqlConnectionUi.sections.find(s => s.id === id);
  if (!section) throw new Error(`Missing section "${id}"`);
  return section.Component;
}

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
      identity={identity}
      ctx={ctx}
    />
  );
}

function baseDraft(overrides: Partial<DbDraft> = {}): DbDraft {
  return {
    dialect: 'mssql',
    host: '127.0.0.1',
    port: 1433,
    user: 'sa',
    password: '',
    sslConfig: { mode: 'disable' },
    ...overrides
  };
}

function showSection(sectionId: string, overrides: Partial<DbDraft> = {}) {
  draft = baseDraft(overrides);
  const Section = getSection(sectionId);
  return render(
    <StrictMode>
      <Form Section={Section} initial={draft} />
    </StrictMode>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('SQL Server connection fields', () => {
  it('shows Domain and Account password for NTLM, and Client secret for Entra service principal', () => {
    showSection('connection', { mssqlOptions: { authType: 'ntlm' } });

    expect(screen.getByLabelText('Domain')).toBeTruthy();
    expect(screen.getByLabelText('Account password')).toBeTruthy();

    fireEvent.click(screen.getByRole('combobox', { name: 'Authentication' }));
    const choice = screen.getByRole('option', {
      name: 'Microsoft Entra ID (service principal)'
    });
    fireEvent.pointerDown(choice);
    fireEvent.pointerUp(choice);
    fireEvent.click(choice);

    expect(draft.mssqlOptions?.authType).toBe('entra-service-principal');
    expect(screen.getByLabelText('Client secret')).toBeTruthy();
    expect(screen.queryByLabelText('Domain')).toBeNull();
    expect(screen.queryByLabelText('Account password')).toBeNull();
  });

  it('splits named instance and port out of Host on blur', () => {
    showSection('connection', { host: '' });

    const hostInput = screen.getByLabelText('Host');
    fireEvent.change(hostInput, { target: { value: 'db01\\SQLEXPRESS,14330' } });
    fireEvent.blur(hostInput);

    expect(draft.host).toBe('db01');
    expect(draft.port).toBe(14330);
    expect(draft.mssqlOptions?.instanceName).toBe('SQLEXPRESS');
  });

  it('renders SQL Server Security and Advanced fields', () => {
    showSection('security', { sslConfig: { mode: 'require' } });
    expect(screen.getByText('TDS 8.0 encryption')).toBeTruthy();
    expect(screen.getByText(/certificate won't be checked/)).toBeTruthy();

    cleanup();

    showSection('advanced');
    expect(screen.getByLabelText('Request timeout (s)')).toBeTruthy();
    expect(screen.getByLabelText('Application name')).toBeTruthy();
    expect(screen.getByText('Read-only intent')).toBeTruthy();
    expect(screen.getByText('Multi-subnet failover')).toBeTruthy();
  });
});
