// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
const updateMock = vi.fn();
let statuses: Record<string, string> = { c1: 'connected' };
const connectMock = vi.fn();

vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => invokeMock(channel, req),
  onExtensionPort: vi.fn()
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock('@host/renderer/tabs', () => ({
  listTabs: () => [{ tabId: 't1' }, { tabId: 't2' }, { tabId: 't3' }],
  updateTabPayload: (_id: string, _kind: string, update: (prev: unknown) => unknown) =>
    updateMock(update)
}));

vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => statuses,
  connectHostConnection: (id: string) => connectMock(id)
}));

const { RedisKeysTab } = await import('./RedisKeysTab');

invokeMock.mockImplementation((channel: string) =>
  channel === 'redis:scan-keys'
    ? Promise.resolve({ keys: [], cursor: undefined, done: true })
    : new Promise(() => undefined)
);

const tab = (tabId: string) => (
  <RedisKeysTab
    tabId={tabId}
    title="Keys"
    isActive
    payload={{ connectionId: 'c1', database: 0, readOnly: true }}
  />
);

describe('RedisKeysTab', () => {
  afterEach(() => {
    cleanup();
    invokeMock.mockClear();
    statuses = { c1: 'connected' };
  });

  it('asks to connect until the connection of a restored tab is open', async () => {
    statuses = {};
    connectMock.mockResolvedValue({ status: 'error', error: 'Connection refused' });
    const view = render(tab('t3'));
    expect(invokeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('redis-keys-connect'));
    await screen.findByText('Connection refused');
    expect(connectMock).toHaveBeenCalledWith('c1');

    statuses = { c1: 'connecting' };
    view.rerender(tab('t3'));
    expect(screen.getByRole('status').textContent).toBe('Connecting…');
    expect(invokeMock).not.toHaveBeenCalled();

    statuses = { c1: 'connected' };
    view.rerender(tab('t3'));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('redis:scan-keys', expect.anything())
    );
  });

  it('keeps its filter when it is shown again', async () => {
    const first = render(tab('t1'));
    const pattern = () => screen.getByTestId('redis-keys-pattern') as HTMLInputElement;
    fireEvent.change(pattern(), { target: { value: 'user:*' } });
    fireEvent.keyDown(pattern(), { key: 'Enter' });
    first.unmount();
    render(tab('t1'));
    expect(pattern().value).toBe('user:*');
    await waitFor(() =>
      expect(invokeMock).toHaveBeenLastCalledWith(
        'redis:scan-keys',
        expect.objectContaining({ match: 'user:*' })
      )
    );
    cleanup();
    render(tab('t2'));
    expect(pattern().value).toBe('');
  });

  it('stays read-only when the delimiter changes', () => {
    render(tab('t3'));
    fireEvent.change(screen.getByTestId('redis-keys-delimiter'), { target: { value: '/' } });
    const update = updateMock.mock.lastCall?.[0] as (prev: unknown) => unknown;
    expect(update({ connectionId: 'c1', database: 0, readOnly: true })).toMatchObject({
      readOnly: true,
      delimiter: '/'
    });
  });
});
