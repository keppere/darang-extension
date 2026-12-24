// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@host/renderer/tabs', () => ({
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn(() => 'new-tab')
}));

import { focusTab, listTabs, openTab } from '@host/renderer/tabs';
import { mongoUi } from '../ui';
import { MongoDocumentsTab } from './MongoDocumentsTab';

const target = { connectionId: 'c1', database: 'shop', table: 'orders' };
const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('opening a collection', () => {
  it('opens a Documents tab named after it', async () => {
    expect(await mongoUi.openTable?.(target)).toBe('new-tab');
    expect(openTab).toHaveBeenCalledWith('mongo-documents', payload, {
      title: 'orders',
      connectionId: 'c1',
      database: 'shop'
    });
  });

  it('focuses the tab already on it, not one on the same name in another database', async () => {
    vi.mocked(listTabs).mockReturnValueOnce([
      { tabId: 'other', payload: { ...payload, database: 'archive' } },
      { tabId: 'open', payload }
    ] as ReturnType<typeof listTabs>);
    expect(await mongoUi.openTable?.(target)).toBe('open');
    expect(focusTab).toHaveBeenCalledWith('open');
    expect(openTab).not.toHaveBeenCalled();
  });
});

describe('MongoDocumentsTab', () => {
  it('names the collection and says its documents cannot be shown yet', () => {
    render(
      <StrictMode>
        <MongoDocumentsTab tabId="t" isActive payload={payload} />
      </StrictMode>
    );
    expect(screen.getByText('shop.orders')).toBeTruthy();
    expect(screen.getByText('Browsing documents is not available yet.')).toBeTruthy();
  });
});
