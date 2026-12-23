// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';
import { useKubeStore } from '../kube.store';
import type { UseKubeListOptions, UseKubeListResult } from '../useKubeList';
import { KubeListTab } from './KubeListTab';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { useUIStore } = await import('@renderer/store/ui.store');

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

vi.mock('../kube.api', () => ({
  kubeApi: {
    namespaces: () => Promise.resolve(['default', 'shop']),
    object: () => Promise.resolve('{}')
  }
}));

vi.mock('../useKubeMetrics', () => ({
  useKubeMetrics: () => ({ available: false, rows: new Map() })
}));

let listImpl: (opts: UseKubeListOptions) => UseKubeListResult;
vi.mock('../useKubeList', () => ({
  useKubeList: (opts: UseKubeListOptions) => listImpl(opts)
}));

const event = (name: string, lastTimestamp: string) => ({
  kind: 'Event',
  metadata: { name, namespace: 'default', creationTimestamp: lastTimestamp },
  lastTimestamp,
  type: 'Normal',
  reason: 'Started',
  message: name,
  involvedObject: { kind: 'Pod', name: 'p' },
  count: 1
});

const eventList = (): UseKubeListResult => ({
  list: {
    columns: [],
    rows: [[''], [''], ['']],
    refs: ['ev-old', 'ev-mid', 'ev-new'].map(name => ({
      group: '',
      version: 'v1',
      resource: 'events',
      kind: 'Event',
      name,
      namespace: 'default'
    })),
    objects: [
      event('ev-old', '2026-11-01T10:00:00Z'),
      event('ev-mid', '2026-11-03T10:00:00Z'),
      event('ev-new', '2026-11-04T10:00:00Z')
    ]
  },
  loading: false,
  loadingMore: false,
  error: '',
  live: true,
  retrying: false,
  loadMore: vi.fn(() => Promise.resolve()),
  refresh: vi.fn()
});

const tab = (resource: string): KubeTab => ({
  id: `tab-${resource}`,
  title: resource,
  kubeClusterId: 'cluster-1',
  kubeResource: { group: '', version: 'v1', resource }
});

const info = (resource: string, kind: string) => ({
  group: '',
  version: 'v1',
  resource,
  kind,
  singular: kind.toLowerCase(),
  namespaced: true,
  verbs: ['list', 'watch'],
  shortNames: []
});

describe('KubeListTab', () => {
  beforeEach(() => {
    listImpl = eventList;
    useKubeStore.setState({
      clusters: [
        {
          id: 'cluster-1',
          name: 'dev',
          kind: 'kubernetes',
          contextName: 'ctx',
          serverUrl: 'https://x',
          authKind: 'token',
          insecureSkipTlsVerify: false,
          credentialSource: 'sealed',
          readOnly: false
        }
      ],
      scope: { 'cluster-1': null },
      resources: { 'cluster-1': [info('events', 'Event'), info('pods', 'Pod')] }
    } as never);
    useUIStore.setState({ hiddenColumns: {} } as never);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const openTab = (resource: string) => {
    const t = tab(resource);
    return render(<KubeListTab tab={t} />);
  };

  it('Events open newest first, though the API lists them oldest first', async () => {
    openTab('events');
    await screen.findAllByText('ev-new');
    const order = screen
      .getAllByText(/^ev-(old|mid|new)$/)
      .map(el => el.textContent)
      .filter((v, i, all) => all.indexOf(v) === i);
    expect(order).toEqual(['ev-new', 'ev-mid', 'ev-old']);
  });

  it('a kind other than Events keeps the order the API gave', async () => {
    listImpl = () => {
      const base = eventList();
      return {
        ...base,
        list: base.list && {
          ...base.list,
          refs: base.list.refs.map(r => ({ ...r, resource: 'pods', kind: 'Pod' }))
        }
      };
    };
    openTab('pods');
    await screen.findAllByText('ev-old');
    const order = screen
      .getAllByText(/^ev-(old|mid|new)$/)
      .map(el => el.textContent)
      .filter((v, i, all) => all.indexOf(v) === i);
    expect(order[0]).toBe('ev-old');
  });

  it('a column hidden for this kind stays hidden when the tab is opened again', async () => {
    openTab('events');
    await screen.findAllByText('ev-new');
    expect(screen.queryByText('Source')).not.toBeNull();
    cleanup();

    useUIStore.getState().setHiddenColumns('kube:cluster-1:/events', ['Source']);
    openTab('events');
    await screen.findAllByText('ev-new');
    expect(screen.queryByText('Source')).toBeNull();
    expect(screen.queryByText('Count')).not.toBeNull();
  });

  it('Ctrl+F inside the list focuses its filter, and an unrelated key does not', async () => {
    openTab('events');
    const filter = (await screen.findByLabelText('Filter Events')) as HTMLInputElement;
    const row = (await screen.findAllByText('ev-new'))[0];

    fireEvent.keyDown(row, { key: 'g', ctrlKey: true });
    expect(document.activeElement).not.toBe(filter);

    fireEvent.keyDown(row, { key: 'f', ctrlKey: true });
    expect(document.activeElement).toBe(filter);
  });
});
