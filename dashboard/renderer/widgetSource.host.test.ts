// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardDocument } from '@shared/types/query.types';

vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('@renderer/bridge/query.api', () => ({ queryApi: {} }));

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { startingSource } = await import('./widgetSource');

const docWith = (defaultConnectionId?: string, defaultDatabase?: string) =>
  ({ metadata: { defaultConnectionId, defaultDatabase } }) as DashboardDocument;

describe('startingSource', () => {
  beforeEach(() => {
    useConnectionsStore.setState({
      configs: [{ id: 'board' }, { id: 'active' }] as never,
      activeConnectionId: 'active',
      activeDatabase: { databaseName: 'live' } as never
    });
  });

  it('is the dashboard’s default connection and database', () => {
    expect(startingSource(docWith('board', 'shop'))).toEqual({
      connectionId: 'board',
      database: 'shop'
    });
  });

  it('is the active connection when the dashboard has none, or its connection was deleted', () => {
    const active = { connectionId: 'active', database: 'live' };
    expect(startingSource(docWith())).toEqual(active);
    expect(startingSource(docWith('deleted', 'shop'))).toEqual(active);
  });

  it('is nothing when there is no connection at all', () => {
    useConnectionsStore.setState({ activeConnectionId: null, activeDatabase: null });
    expect(startingSource(docWith())).toEqual({});
  });
});
