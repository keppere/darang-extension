// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { KubeClusterConfig } from '@ext/kubernetes/shared/types';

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

import { useKubeStore } from '../kube.store';
import { useKubeTabStatusStore } from '../kubeTabStatus.store';
import { KubeStatusBar, listCountText } from './KubeStatusBar';

const cluster = {
  id: 'c1',
  name: 'Prod',
  contextName: 'prod-ctx',
  serverUrl: 'https://10.0.0.1:6443',
  readOnly: true,
  environment: 'production',
  defaultNamespace: 'shop'
} as KubeClusterConfig;
const tab = { tabId: 't1', payload: { clusterId: 'c1' } };

beforeEach(() => {
  useKubeStore.setState({
    clusters: [cluster],
    connections: { c1: { state: 'connected', serverVersion: 'v1.30.4+k3s1' } },
    resources: {},
    scope: {}
  });
  useKubeTabStatusStore.setState({ byTab: {} });
});
afterEach(cleanup);

describe('listCountText', () => {
  it('says the rows the way the grid footer does', () => {
    const base = { shown: 24, loaded: 24, more: false, filtered: false };
    expect(listCountText(base)).toBe('24 items');
    expect(listCountText({ ...base, shown: 1, loaded: 1 })).toBe('1 item');
    expect(listCountText({ ...base, loaded: 500, more: true })).toBe('500+ items');
    expect(listCountText({ ...base, shown: 3, filtered: true })).toBe('3 of 24 items');
  });
});

/** The popup over the version badge, where everything but the version now lives. */
const openPopup = () => fireEvent.mouseEnter(screen.getByText('v1.30.4+k3s1'));

describe('KubeStatusBar', () => {
  it('says only the version, and keeps the rest for the popup', () => {
    render(<KubeStatusBar {...tab} />);
    expect(screen.getByText('v1.30.4+k3s1')).toBeDefined();
    for (const text of ['Connected', 'shop', 'production', 'Production', 'Read-only']) {
      expect(screen.queryByText(text)).toBeNull();
    }

    openPopup();
    expect(screen.getByText('Connected')).toBeDefined();
    expect(screen.getByText('shop')).toBeDefined();
    expect(screen.getByText('production')).toBeDefined();
    expect(screen.getByText('Read-only')).toBeDefined();
  });

  it('says all namespaces when the cluster is not scoped to one', () => {
    useKubeStore.setState({ scope: { c1: null } });
    render(<KubeStatusBar {...tab} />);
    openPopup();
    expect(screen.getByText('All namespaces')).toBeDefined();
  });

  it('tells a credential plugin that is waiting from a lost connection', () => {
    useKubeStore.setState({
      connections: { c1: { state: 'connecting', pendingExec: { command: 'aws' } as never } }
    });
    const { unmount } = render(<KubeStatusBar {...tab} />);
    expect(screen.getByText('Waiting for credential approval')).toBeDefined();
    unmount();
    useKubeStore.setState({ connections: { c1: { state: 'error', message: 'refused' } } });
    render(<KubeStatusBar {...tab} />);
    expect(screen.getByText('Connection lost')).toBeDefined();
  });

  it('lists what the cluster is when the version is hovered', () => {
    render(<KubeStatusBar {...tab} />);
    openPopup();
    expect(screen.getByText('https://10.0.0.1:6443')).toBeDefined();
    expect(screen.getByText('prod-ctx')).toBeDefined();
  });

  it("follows the list tab's own count and whether it is live, in the popup", () => {
    render(<KubeStatusBar {...tab} />);
    openPopup();
    expect(screen.queryByText('Live')).toBeNull();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'list',
        shown: 3,
        loaded: 24,
        more: false,
        loading: false,
        live: true,
        retrying: false,
        filtered: true
      })
    );
    expect(screen.getByText('3 of 24 items')).toBeDefined();
    expect(screen.getByText('Live')).toBeDefined();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'list',
        shown: 24,
        loaded: 24,
        more: false,
        loading: false,
        live: false,
        retrying: true,
        filtered: false
      })
    );
    expect(screen.getByText('Reconnecting…')).toBeDefined();
  });

  it('follows the object tab watch state (Live, Reconnecting…, Deleted, Paused)', () => {
    render(<KubeStatusBar {...tab} />);
    openPopup();
    expect(screen.queryByText('Live')).toBeNull();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'object',
        live: true,
        reconnecting: false,
        deleted: false
      })
    );
    expect(screen.getByText('Live')).toBeDefined();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'object',
        live: false,
        reconnecting: true,
        deleted: false
      })
    );
    expect(screen.getByText('Reconnecting…')).toBeDefined();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'object',
        live: true,
        reconnecting: false,
        deleted: true
      })
    );
    expect(screen.getByText('Deleted')).toBeDefined();
    // Deleted shows in error tone instead of Live
    expect(screen.queryByText('Live')).toBeNull();

    act(() =>
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'object',
        live: false,
        reconnecting: false,
        deleted: false
      })
    );
    expect(screen.getByText('Paused')).toBeDefined();
  });
});
