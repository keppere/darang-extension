// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
import { withKnownConnection } from './dashboardAiActions';

const { useConnectionsStore } = await import('@renderer/store/connections.store');

describe('withKnownConnection', () => {
  beforeEach(() => {
    useConnectionsStore.setState({ configs: [{ id: 'real-1', name: 'Shop' }] as never });
  });

  it('drops a placeholder or invented connection so the widget uses the dashboard’s own', () => {
    expect(
      withKnownConnection({ sql: 'SELECT 1', connectionId: '<id>', database: '<db>' })
    ).toEqual({ sql: 'SELECT 1' });
    expect(withKnownConnection({ sql: 'SELECT 1', connectionId: 'Shop', database: 'x' })).toEqual({
      sql: 'SELECT 1'
    });
    expect(withKnownConnection({ sql: 'SELECT 1', database: 'orphan-db' })).toEqual({
      sql: 'SELECT 1'
    });
  });

  it('keeps a connection that exists, with its database', () => {
    const spec = { sql: 'SELECT 1', connectionId: 'real-1', database: 'shop' };
    expect(withKnownConnection(spec)).toEqual(spec);
  });

  it('leaves a widget that names no connection alone', () => {
    const spec: { sql: string; connectionId?: string } = { sql: 'SELECT 1' };
    expect(withKnownConnection(spec)).toBe(spec);
  });
});
