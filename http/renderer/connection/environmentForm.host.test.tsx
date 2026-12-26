// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button } from '@host/renderer/ui';
import type { DialogContext, SectionProps } from '@host/renderer/connectionDialog';
import { DEFAULT_NETWORK } from '@ext/http/shared/environment';
import { networkFormOf } from '@ext/http/shared/networkForm';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';

vi.hoisted(() => {
  Object.assign(window, { electron: { connection: {}, query: {}, schema: {} } });
});
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    listEnvironments: vi.fn(),
    saveEnvironment: vi.fn(async () => ({ id: 'e1' })),
    pickFile: vi.fn()
  }
}));
vi.mock('../http.api', () => ({ httpApi: apiMock }));

const { hosts } = vi.hoisted(() => ({
  hosts: [
    { id: 'h1', name: 'bastion', kindLabel: 'SSH', configKey: 'sshTunnel' },
    { id: 'c1', name: 'prod', kindLabel: 'Kubernetes', configKey: 'kubeTunnel' },
    {
      id: 'c2',
      name: 'old',
      kindLabel: 'Kubernetes',
      configKey: 'kubeTunnel',
      problem: 'not-installed'
    }
  ]
}));
vi.mock('@host/renderer/query', () => ({ useTunnelHosts: () => hosts }));

import { useEnvironmentsStore } from '../environments.store';
import { environmentConnectionKind } from './environmentConnectionKind';
import {
  draftFromEnvironment,
  emptyEnvironmentDraft,
  type EnvironmentDraft
} from './environmentDraft';
import { emptyNetworkDraft } from './networkDraft';
import { HTTP_ENVIRONMENT_KIND, validateEnvironmentDraft } from './environmentKind';
import { EnvironmentNetworkSection } from './EnvironmentNetworkSection';
import { EnvironmentSignInSection } from './EnvironmentSignInSection';
import { EnvironmentSecretsSection, EnvironmentVariablesSection } from './environmentSections';

const saved: HttpEnvironmentSummary = {
  id: 'e1',
  name: 'Staging',
  projects: [],
  environment: 'staging',
  baseUrl: 'https://api.example.com',
  variables: [{ id: 'v1', name: 'tenant', value: 'acme' }],
  secrets: [{ id: 's1', name: 'apiToken' }],
  allowedOrigins: ['https://auth.example.com'],
  asksBeforeChanges: true,
  network: networkFormOf(DEFAULT_NETWORK),
  unpickedFiles: []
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

  it.each([
    ['https://api.example.com/v1', 'api.example.com'],
    ['localhost:3000', 'localhost:3000'],
    ['https://{{tenant}}.example.com', 'acme.example.com'],
    ['', 'New environment']
  ])('suggests a name for the base URL %j', (baseUrl, name) => {
    const { variables } = saved;
    expect(
      HTTP_ENVIRONMENT_KIND.suggestName?.({ ...emptyEnvironmentDraft(), baseUrl, variables })
    ).toBe(name);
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

  it('keeps the saved proxy password unless one is typed or the user name goes', () => {
    const network = {
      ...saved.network,
      proxy: { url: 'http://p.test:1', username: 'me', hasPassword: true, bypass: ['a', 'b'] }
    };
    render(
      <Form
        Section={EnvironmentNetworkSection}
        initial={draftFromEnvironment({ ...saved, network }).draft}
      />
    );
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ network });
    const address = screen.getByLabelText('Proxy address');
    fireEvent.change(address, { target: { value: 'http://other.test:1' } });
    expect(screen.getByLabelText<HTMLInputElement>('Proxy password').placeholder).toBe('');
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ network: { proxy: { hasPassword: false } } });
    fireEvent.change(address, { target: { value: 'http://p.test:1' } });
    fireEvent.change(screen.getByLabelText('Proxy password'), { target: { value: 'new' } });
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ network: { proxy: { password: 'new' } } });
    fireEvent.change(screen.getByLabelText('Proxy user name'), { target: { value: ' ' } });
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({
      network: { proxy: { hasPassword: false, password: undefined } }
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Send through a proxy' }));
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({ network: { proxy: undefined } });
  });

  it('makes a secret of the password typed for its sign-in', () => {
    const auth = { kind: 'basic' as const, username: 'me', password: '{{apiToken}}' };
    render(
      <Form
        Section={EnvironmentSignInSection}
        initial={draftFromEnvironment({ ...saved, auth }).draft}
      />
    );
    const save = () => fireEvent.click(screen.getByText('Save'));
    const password = screen.getByLabelText<HTMLInputElement>('Password');
    expect(password).toMatchObject({ type: 'text', value: '{{apiToken}}' });
    save();
    expect(lastSaved()[0]).toMatchObject({ auth, secrets: [{ id: 's1' }] });

    fireEvent.change(password, { target: { value: 'hunter2' } });
    expect(password).toMatchObject({ type: 'password', value: 'hunter2' });
    save();
    expect(lastSaved()[0]).toMatchObject({
      auth: { ...auth, password: '{{basicPassword}}' },
      secrets: [{ id: 's1' }, { name: 'basicPassword', value: 'hunter2' }]
    });
  });

  it('goes through a host or into a cluster, with the proxy off meanwhile', () => {
    const proxy = { url: 'http://p.test:1', hasPassword: false, bypass: [] };
    const network = { ...saved.network, proxy };
    render(
      <Form
        Section={EnvironmentNetworkSection}
        initial={draftFromEnvironment({ ...saved, network }).draft}
      />
    );
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Reach the server' }));
      const choice = screen.getByRole('option', { name });
      fireEvent.pointerDown(choice);
      fireEvent.pointerUp(choice);
      fireEvent.click(choice);
    };
    const save = () => fireEvent.click(screen.getByText('Save'));
    choose('bastion (SSH)');
    expect(screen.queryByLabelText('Proxy address')).toBeNull();
    save();
    expect(lastSaved()[0]).toMatchObject({
      network: { route: { sshTunnel: { hostId: 'h1' } }, proxy: undefined }
    });

    choose('prod (Kubernetes)');
    for (const [label, value] of [
      ['Namespace', ' shop '],
      ['Service', 'web'],
      ['Port', '8080']
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    save();
    const kubeTunnel = {
      clusterId: 'c1',
      namespace: 'shop',
      kind: 'service',
      name: 'web',
      port: 8080
    };
    expect(lastSaved()[0]).toMatchObject({ network: { route: { kubeTunnel }, proxy: undefined } });

    choose('Directly');
    save();
    expect(lastSaved()[0]).toMatchObject({ network: { route: undefined, proxy } });
  });

  it('shows a saved route that is not here, and what a cluster route misses', () => {
    const kubeTunnel = {
      clusterId: 'gone',
      namespace: '',
      kind: 'pod' as const,
      name: 'web-0',
      port: 80
    };
    const network = { ...saved.network, route: { kubeTunnel } };
    const { draft } = draftFromEnvironment({ ...saved, network });
    render(<Form Section={EnvironmentNetworkSection} initial={draft} />);
    expect(screen.getByRole('combobox', { name: 'Reach the server' }).textContent).toContain(
      'Not saved on this device'
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Reach the server' }));
    const uninstalled = screen.getByRole('option', { name: 'old (Kubernetes is not installed)' });
    expect(uninstalled.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/is not saved on this device/)).toBeTruthy();
    expect(validateEnvironmentDraft(draft)).toMatchObject({
      network: { routeNamespace: 'Enter the namespace.' }
    });
  });

  it('takes certificate files from the file dialog, and asks for a synced one again', async () => {
    const network = {
      ...saved.network,
      clientCertificate: {
        certificateFile: '/old/c.pem',
        keyFile: '/old/c.key',
        hasPassphrase: true
      }
    };
    const { draft } = draftFromEnvironment({
      ...saved,
      network,
      unpickedFiles: ['/old/c.pem']
    });
    render(<Form Section={EnvironmentNetworkSection} initial={draft} />);
    expect(screen.getByText(/Choose this file again/)).toBeDefined();
    const field = screen.getByLabelText<HTMLInputElement>('Client certificate');
    expect(field.readOnly).toBe(true);
    apiMock.pickFile.mockResolvedValueOnce('/new/c.p12');
    fireEvent.click(screen.getByLabelText('Browse for Client certificate'));
    expect(await screen.findByDisplayValue('/new/c.p12')).toBe(field);
    expect(screen.queryByText(/Choose this file again/)).toBeNull();
    fireEvent.click(screen.getByText('Save'));
    expect(lastSaved()[0]).toMatchObject({
      network: {
        clientCertificate: {
          certificateFile: '/new/c.p12',
          keyFile: undefined,
          hasPassphrase: false
        }
      }
    });
  });

  it('shows each problem in the section that owns it', () => {
    const errors = validateEnvironmentDraft({
      ...emptyEnvironmentDraft(),
      baseUrl: 'ftp://api.example.com',
      variables: [{ id: 'v1', name: '', value: 'x' }],
      secrets: [{ id: 's1', name: 'pin', isSaved: false }],
      network: { ...emptyNetworkDraft(), usesProxy: true, proxyUrl: 'p.test' }
    });
    expect(errors).toEqual({
      address: { baseUrl: expect.any(String) },
      variables: { v1: 'Enter a name.' },
      secrets: { 's1:value': 'Enter a value.' },
      network: { proxyUrl: expect.any(String) }
    });
  });

  it('opens a saved environment, but not one that cannot be read', () => {
    expect(environmentConnectionKind.loadSaved('e1')?.identity.name).toBe('Staging');
    useEnvironmentsStore.setState({ environments: [{ ...saved, problem: 'locked' }] });
    expect(environmentConnectionKind.loadSaved('e1')).toBeUndefined();
  });
});
