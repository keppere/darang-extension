// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UiState from '@host/renderer/uiState';
import { orderedDialects } from '@host/shared/dialects/registry';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';

const { newConnectionOfKind, select, alert, object } = vi.hoisted(() => ({
  newConnectionOfKind: vi.fn(),
  select: vi.fn(),
  alert: vi.fn(),
  object: vi.fn()
}));
vi.mock('@host/renderer/uiState', async importOriginal => ({
  ...(await importOriginal<typeof UiState>()),
  newConnectionOfKind
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { select, alert } }));
vi.mock('./kube.api', () => ({ kubeApi: { object } }));

const { openAsDatabase } = await import('./openAsDatabase');
const { TUNNEL_DATABASES } = await import('./databaseTargets');

const ref: KubeObjectRef = {
  group: '',
  version: 'v1',
  resource: 'services',
  kind: 'Service',
  name: 'store',
  namespace: 'data'
};
const serviceOn = (port: number) =>
  object.mockResolvedValue(JSON.stringify({ kind: 'Service', spec: { ports: [{ port }] } }));

describe('openAsDatabase', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['postgresql', 5432],
    ['mongodb', 27017],
    ['redis', 6379]
  ])('opens a new %s connection for a Service on port %i', async (dialect, port) => {
    serviceOn(port);
    await openAsDatabase('c1', ref);
    expect(select).not.toHaveBeenCalled();
    expect(newConnectionOfKind).toHaveBeenCalledWith(dialect, {
      host: 'store.data.svc',
      port,
      kubeTunnel: { clusterId: 'c1', namespace: 'data', kind: 'service', name: 'store', port }
    });
  });

  it('asks which database another port is', async () => {
    serviceOn(9999);
    select.mockResolvedValue('redis');
    await openAsDatabase('c1', ref);
    expect(select.mock.calls[0][0].options).toContainEqual({ value: 'mongodb', label: 'MongoDB' });
    expect(newConnectionOfKind).toHaveBeenCalledWith(
      'redis',
      expect.objectContaining({ host: 'store.data.svc', port: 9999 })
    );
  });

  it('offers every dialect that can go through a tunnel, on its default port', () => {
    const tunnelled = orderedDialects('picker').flatMap(({ id, manifest, caps }) =>
      caps.connection.supportsSshTunnel
        ? [{ dialect: id, label: manifest.label, port: caps.connection.defaultPort }]
        : []
    );
    const byPort = (a: { port: number | null }, b: { port: number | null }) =>
      Number(a.port) - Number(b.port);
    expect([...TUNNEL_DATABASES].sort(byPort)).toEqual(tunnelled.sort(byPort));
  });
});
