import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NETWORK } from '../shared/environment';
import { networkFormOf } from '../shared/networkForm';
import type { HttpEnvironmentSummary } from '../shared/environmentSummary';

const { listEnvironments } = vi.hoisted(() => ({ listEnvironments: vi.fn() }));
vi.mock('./http.api', () => ({ httpApi: { listEnvironments } }));
vi.mock('@host/renderer/ipc', () => ({ extensionIpcAvailable: () => true }));
vi.mock('@host/renderer/recentConnections', () => ({ forgetConnection: vi.fn() }));

import { useEnvironmentsStore } from './environments.store';

const named = (name: string): HttpEnvironmentSummary => ({
  id: name,
  name,
  projects: [],
  baseUrl: '',
  variables: [],
  secrets: [],
  allowedOrigins: [],
  asksBeforeChanges: true,
  network: networkFormOf(DEFAULT_NETWORK),
  unpickedFiles: []
});
const names = () => useEnvironmentsStore.getState().environments.map(({ name }) => name);

beforeEach(() => useEnvironmentsStore.setState({ environments: [] }));

describe('loading environments', () => {
  it('sorts them, and shows nothing when they cannot be read', async () => {
    listEnvironments.mockResolvedValueOnce([named('b'), named('a')]);
    await useEnvironmentsStore.getState().load();
    expect(names()).toEqual(['a', 'b']);
    listEnvironments.mockRejectedValueOnce(new Error('signed out'));
    await useEnvironmentsStore.getState().load();
    expect(names()).toEqual([]);
  });

  it('ignores an earlier load that ends later', async () => {
    const early = Promise.withResolvers<HttpEnvironmentSummary[]>();
    listEnvironments.mockReturnValueOnce(early.promise).mockResolvedValueOnce([named('new')]);
    const first = useEnvironmentsStore.getState().load();
    await useEnvironmentsStore.getState().load();
    early.resolve([named('old')]);
    await first;
    expect(names()).toEqual(['new']);
  });
});
