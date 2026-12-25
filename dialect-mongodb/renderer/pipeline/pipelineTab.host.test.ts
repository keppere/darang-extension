// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

// The bridge reads it as soon as a module of the app loads.
vi.hoisted(() => {
  const handler: ProxyHandler<() => undefined> = { get: () => new Proxy(() => undefined, handler) };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});
vi.mock('@host/renderer/tabs', async importOriginal => ({
  ...(await importOriginal<object>()),
  readTabPayload: vi.fn()
}));

import { getTabKind } from '@host/renderer/tabKinds';
import { readTabPayload } from '@host/renderer/tabs';
import { activateForTest } from '@host/renderer/testing/activateForTest';
import { mongoRenderer } from '../index';

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };

describe('a pipeline that would be lost', () => {
  it('is asked about by the host, which asks for a tab and for the window', () => {
    activateForTest(mongoRenderer);
    const edits = getTabKind('mongo-pipeline')?.unsavedEdits;
    vi.mocked(readTabPayload).mockReturnValue({ ...payload, text: '[{ $limit: 5 }]' });
    expect(edits?.count('t')).toBe(1);
    expect(edits?.describe(1)).toBe('a pipeline that was never saved');
    vi.mocked(readTabPayload).mockReturnValue(payload);
    expect(edits?.count('t')).toBe(0);
  });
});
