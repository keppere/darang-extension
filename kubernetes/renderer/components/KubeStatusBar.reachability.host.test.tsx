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
import { KubeStatusBar } from './KubeStatusBar';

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

describe('KubeStatusBar reachability', () => {
  it('shows the version, then marks it not reachable with a tooltip, and keeps the version', () => {
    const { rerender } = render(<KubeStatusBar {...tab} />);
    const badge = () => screen.getByText('v1.30.4+k3s1').closest('[data-tone]') as HTMLElement;
    expect(badge().dataset.tone).toBe('ok');

    // Mark cluster not reachable at specific timestamp
    const since = new Date('2026-11-05T14:02:15Z').getTime();
    const timeStr = new Date(since).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: false,
        since,
        error: 'ECONNREFUSED'
      });
    });

    rerender(<KubeStatusBar {...tab} />);

    // The version stays, with the state's colour; the words are in the popup.
    expect(badge().dataset.tone).toBe('error');
    expect(badge().getAttribute('title')).toBe(`ECONNREFUSED Not reachable since ${timeStr}.`);
    expect(screen.queryByText('Not reachable')).toBeNull();
    fireEvent.mouseEnter(badge());
    expect(screen.getByText('Not reachable')).toBeDefined();
    expect(screen.queryByText('Connected')).toBeNull();
  });

  it('respects precedence: state takes priority over reachability', () => {
    // When state is error, it shows Connection lost even if reachable is set
    useKubeStore.setState({
      connections: {
        c1: {
          state: 'error',
          message: 'TLS handshake failed',
          reachable: { ok: false, since: 12345, error: 'ECONNREFUSED' }
        }
      }
    });

    const { rerender } = render(<KubeStatusBar {...tab} />);
    expect(screen.getByText('Connection lost')).toBeDefined();
    expect(screen.queryByText('Not reachable')).toBeNull();

    // When state is connecting, it shows Connecting...
    useKubeStore.setState({
      connections: {
        c1: {
          state: 'connecting',
          reachable: { ok: false, since: 12345, error: 'ECONNREFUSED' }
        }
      }
    });

    rerender(<KubeStatusBar {...tab} />);
    expect(screen.getByText('Connecting…')).toBeDefined();
    expect(screen.queryByText('Not reachable')).toBeNull();

    // When state is disconnected, it shows Not connected
    useKubeStore.setState({
      connections: {
        c1: {
          state: 'disconnected',
          reachable: { ok: false, since: 12345, error: 'ECONNREFUSED' }
        }
      }
    });

    rerender(<KubeStatusBar {...tab} />);
    expect(screen.getByText('Not connected')).toBeDefined();
    expect(screen.queryByText('Not reachable')).toBeNull();
  });

  it('follow state says Paused while not reachable', () => {
    render(<KubeStatusBar {...tab} />);

    // Publish live watch status
    act(() => {
      useKubeTabStatusStore.getState().publish('t1', {
        type: 'list',
        shown: 10,
        loaded: 10,
        more: false,
        loading: false,
        live: true,
        retrying: false,
        filtered: false
      });
    });

    fireEvent.mouseEnter(screen.getByText('v1.30.4+k3s1'));
    expect(screen.getByText('Live')).toBeDefined();

    // Flip reachability to not ok
    act(() => {
      useKubeStore.getState().setReachability({
        id: 'c1',
        ok: false,
        since: Date.now(),
        error: 'timeout'
      });
    });

    // Should now show Paused instead of Live
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText('Paused')).toBeDefined();
  });
});
