// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button } from '@host/renderer/ui';
import type { DialogContext, SectionProps } from '@host/renderer/connectionDialog';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';

vi.hoisted(() => {
  Object.assign(window, { electron: { connection: {}, query: {}, schema: {} } });
});
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
const { apiMock } = vi.hoisted(() => ({
  apiMock: { listEnvironments: vi.fn(), saveEnvironment: vi.fn(async () => ({ id: 'e1' })) }
}));
vi.mock('../http.api', () => ({ httpApi: apiMock }));

import { useEnvironmentsStore } from '../environments.store';
import { environmentConnectionKind } from './environmentConnectionKind';
import {
  draftFromEnvironment,
  emptyEnvironmentDraft,
  type EnvironmentDraft
} from './environmentDraft';
import { HTTP_ENVIRONMENT_KIND, validateEnvironmentDraft } from './environmentKind';
import { EnvironmentSecretsSection, EnvironmentVariablesSection } from './environmentSections';

const saved: HttpEnvironmentSummary = {
  id: 'e1',
  name: 'Staging',
  projects: [],
  environment: 'staging',
  baseUrl: 'https://api.example.com',
  variables: [{ id: 'v1', name: 'tenant', value: 'acme' }],
  secrets: [{ id: 's1', name: 'apiToken' }],
  allowedOrigins: ['https://auth.example.com']
};
const identity = { name: 'Staging', environment: 'staging' as const, color: '' };
const ctx: DialogContext = {
  isNew: false,
  configId: 'e1',
  createItem: async () => null,
  askPassword: async () => null,
  askInDialog: () => new Promise(() => {}),
  cache: { get: () => undefined, set: () => {} }
};

/** One section over a draft of its own, with a button that saves it. */
function Form({
  Section,
  initial
}: {
  Section: (props: SectionProps<EnvironmentDraft>) => React.JSX.Element;
  initial: EnvironmentDraft;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <>
      <Section
        draft={draft}
        patch={patch => setDraft(current => ({ ...current, ...patch }))}
        errors={{}}
        identity={identity}
        ctx={ctx}
      />
      <Button onClick={() => void HTTP_ENVIRONMENT_KIND.save(draft, identity, ctx)}>Save</Button>
    </>
  );
}
const lastSaved = () => apiMock.saveEnvironment.mock.lastCall as unknown as [object];

beforeEach(() => {
  apiMock.saveEnvironment.mockClear();
  useEnvironmentsStore.setState({ environments: [saved] });
});

afterEach(cleanup);

describe('the environment form', () => {
  it('sends a saved secret back by id, with a value only when one was typed', () => {
    render(
      <Form Section={EnvironmentSecretsSection} initial={draftFromEnvironment(saved).draft} />
    );
    const value = screen.getByLabelText<HTMLInputElement>('Value of apiToken');
    expect(value.value).toBe('');
    expect(value.type).toBe('password');

    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({
      id: 'e1',
      secrets: [{ id: 's1', name: 'apiToken', value: undefined }],
      removedSecretIds: []
    });

    fireEvent.change(value, { target: { value: 'new-token' } });
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ secrets: [{ id: 's1', value: 'new-token' }] });
  });

  it('names the saved secrets that were removed, and forgets a new one', () => {
    render(
      <Form Section={EnvironmentSecretsSection} initial={draftFromEnvironment(saved).draft} />
    );
    fireEvent.click(screen.getByText('Add secret'));
    fireEvent.click(screen.getByLabelText('Remove secret 2'));
    fireEvent.click(screen.getByLabelText('Remove apiToken'));
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ secrets: [], removedSecretIds: ['s1'] });
  });

  it('adds, switches off and saves variables, leaving blank rows out', () => {
    render(
      <Form Section={EnvironmentVariablesSection} initial={draftFromEnvironment(saved).draft} />
    );
    fireEvent.click(screen.getByLabelText('Use tenant'));
    fireEvent.click(screen.getByText('Add variable'));
    fireEvent.click(screen.getByText('Add variable'));
    fireEvent.change(screen.getByLabelText('Name of variable 2'), {
      target: { value: ' region ' }
    });
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({
      variables: [
        { id: 'v1', enabled: false },
        { name: 'region', value: '' }
      ]
    });
  });

  it('shows each problem in the section that owns it', () => {
    const errors = validateEnvironmentDraft({
      ...emptyEnvironmentDraft(),
      baseUrl: 'api.example.com',
      variables: [{ id: 'v1', name: '', value: 'x' }],
      secrets: [{ id: 's1', name: 'pin', isSaved: false }]
    });
    expect(errors).toEqual({
      address: { baseUrl: expect.any(String) },
      variables: { v1: 'Enter a name.' },
      secrets: { 's1:value': 'Enter a value.' }
    });
  });

  it('opens a saved environment, but not one that cannot be read', () => {
    expect(environmentConnectionKind.loadSaved('e1')?.identity.name).toBe('Staging');
    useEnvironmentsStore.setState({ environments: [{ ...saved, problem: 'locked' }] });
    expect(environmentConnectionKind.loadSaved('e1')).toBeUndefined();
  });
});
