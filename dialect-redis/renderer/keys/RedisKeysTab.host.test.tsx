// @vitest-environment happy-dom
import { StrictMode } from 'react';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIS_CONFLICT_MESSAGE } from '@ext/dialect-redis/shared/redisEdits';
import { fakeRedis } from './fakeRedis.fixtures';
import { keyOf } from './list/keyList.fixtures';
import { announceKeyChange } from './redisKeyChanges';

let redis = fakeRedis({});
let statuses: Record<string, string> = { c1: 'connected' };
const connect = vi.fn();
const confirm = vi.fn(() => Promise.resolve(true));
const openRedisKeyTab = vi.fn();

// The grid reaches the host's stores, which read the bridge as they load.
vi.hoisted(() => {
  const bridge: unknown = new Proxy(() => undefined, { get: () => bridge, apply: () => bridge });
  vi.stubGlobal('electron', bridge);
});
vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => redis.invoke(channel, req),
  onExtensionPort: vi.fn()
}));
vi.mock('@host/renderer/dialogs', () => ({ hostDialogs: { confirm: () => confirm() } }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => statuses,
  connectHostConnection: (id: string) => connect(id)
}));
vi.mock('@host/renderer/textEditor', () => ({
  TextBox: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => (
    <textarea aria-label="Value" value={value} onChange={e => onChange(e.target.value)} />
  )
}));
vi.mock('./redisKeysTabs', () => ({
  openRedisKeyTab: (payload: unknown) => openRedisKeyTab(payload)
}));

// The whole tab and its grid: a busy machine takes more than the default second.
configure({ asyncUtilTimeout: 5000 });

const { RedisKeysTab } = await import('./RedisKeysTab');
const { dropDrafts, unsavedDrafts } = await import('./detail/redisDrafts.store');

const tab = (tabId: string, readOnly = false) => (
  <StrictMode>
    <RedisKeysTab
      tabId={tabId}
      title="Keys"
      isActive
      payload={{ connectionId: 'c1', database: 0, readOnly }}
    />
  </StrictMode>
);

const keyCells = () => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="redis-keys-tab"] .abc-grid-row')
];
const names = () =>
  keyCells()
    .map(row => row.querySelectorAll('.abc-grid-cell')[1]?.textContent)
    .filter(Boolean);
const nameCell = (name: string) => screen.getByText(name, { selector: '.abc-grid-row *' });
const input = (testId: string) => screen.getByTestId(testId) as HTMLInputElement;

async function openKey(name: string) {
  fireEvent.doubleClick(await waitFor(() => nameCell(name)));
  await screen.findByTestId('redis-key-save-bar');
}

beforeEach(() => {
  redis = fakeRedis({
    'cart:1': { milk: 'oat' },
    'cart:2': { milk: 'soy' },
    note: 'open at eight'
  });
  statuses = { c1: 'connected' };
});
afterEach(() => {
  cleanup();
  dropDrafts(unsavedDrafts('c1', 0).map(({ target }) => target));
  vi.clearAllMocks();
});

describe('RedisKeysTab', () => {
  it('asks to connect until the connection of a restored tab is open', async () => {
    statuses = {};
    connect.mockResolvedValue({ status: 'error', error: 'Connection refused' });
    const view = render(tab('gate'));
    fireEvent.click(screen.getByTestId('redis-keys-connect'));
    await screen.findByText('Connection refused');
    expect(connect).toHaveBeenCalledWith('c1');
    expect(redis.invoke).not.toHaveBeenCalled();

    statuses = { c1: 'connected' };
    view.rerender(tab('gate'));
    await waitFor(() => expect(names()).toEqual(['cart:1', 'cart:2', 'note']));
  });

  it('searches on the server, and has the search again when it is shown again', async () => {
    const first = render(tab('search'));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.change(input('redis-keys-search'), { target: { value: 'cart' } });
    fireEvent.keyDown(input('redis-keys-search'), { key: 'Enter' });
    await waitFor(() => expect(names()).toEqual(['cart:1', 'cart:2']));
    expect(redis.requests('redis:scan-keys').at(-1)).toMatchObject({ match: '*cart*' });
    first.unmount();

    render(tab('search'));
    expect(input('redis-keys-search').value).toBe('cart');
    await waitFor(() => expect(names()).toEqual(['cart:1', 'cart:2']));
    cleanup();
    render(tab('another'));
    expect(input('redis-keys-search').value).toBe('');
  });

  it('opens a key beside the table, saves its new name and value at once, and closes on Escape', async () => {
    render(tab('drawer'));
    await openKey('note');
    fireEvent.change(input('redis-key-name'), { target: { value: 'hours' } });
    fireEvent.change(await screen.findByLabelText('Value'), { target: { value: 'at nine' } });
    expect(screen.getByTestId('redis-key-changes').textContent).toBe('2 unsaved changes (2 edits)');
    // The row shows what would be saved.
    expect(names()).toEqual(['cart:1', 'cart:2', 'hours']);
    expect(redis.keys.has('note')).toBe(true);

    fireEvent.click(screen.getByTestId('redis-key-save'));
    await waitFor(() => expect(redis.keys.get('hours')).toBe('at nine'));
    expect(redis.requests('redis:save-key')).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByTestId('redis-key-changes').textContent).toBe('No changes')
    );
    expect(input('redis-key-name').value).toBe('hours');
    expect(names()).toEqual(['cart:1', 'cart:2', 'hours']);

    fireEvent.keyDown(input('redis-key-name'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('redis-key-detail')).toBeNull());
  });

  it('keeps what was typed in a key while another one is shown', async () => {
    render(tab('drafts'));
    await openKey('note');
    fireEvent.change(await screen.findByLabelText('Value'), { target: { value: 'at nine' } });
    await openKey('cart:1');
    expect(screen.getByTestId('redis-key-changes').textContent).toBe('No changes');
    await openKey('note');
    expect(((await screen.findByLabelText('Value')) as HTMLTextAreaElement).value).toBe('at nine');
    fireEvent.click(screen.getByTestId('redis-key-discard'));
    expect((screen.getByLabelText('Value') as HTMLTextAreaElement).value).toBe('open at eight');
  });

  it('leaves out a changed key that is not in the list', async () => {
    render(tab('elsewhere'));
    await waitFor(() => expect(names()).toHaveLength(3));
    fireEvent.change(input('redis-keys-search'), { target: { value: 'cart' } });
    fireEvent.keyDown(input('redis-keys-search'), { key: 'Enter' });
    await waitFor(() => expect(names()).toEqual(['cart:1', 'cart:2']));
    const reads = redis.requests('redis:key-details').length;
    const change = (name: string) =>
      act(async () =>
        announceKeyChange({
          connectionId: 'c1',
          database: 0,
          kind: 'saved',
          key: keyOf(name),
          previousKey: keyOf(name)
        })
      );
    await change('note');
    expect(redis.requests('redis:key-details')).toHaveLength(reads);
    await change('cart:2');
    expect(redis.requests('redis:key-details')).toHaveLength(reads + 1);
    expect(names()).toEqual(['cart:1', 'cart:2']);
  });

  it('shows a change at a JSON path at that path when the key is opened again', async () => {
    redis = fakeRedis({ 'json:ann': '{"name":"Ann","age":30}', note: 'x' });
    render(tab('json'));
    await openKey('json:ann');
    const goTo = async (path: string) => {
      fireEvent.change(await screen.findByTestId('redis-json-path'), { target: { value: path } });
      fireEvent.keyDown(input('redis-json-path'), { key: 'Enter' });
    };
    await goTo('$.nothing');
    await screen.findByText('Nothing at $.nothing.');
    await goTo('$.name');
    const editor = async () => (await screen.findByLabelText('Value')) as HTMLTextAreaElement;
    await waitFor(async () => expect((await editor()).value).toBe('"Ann"'));
    fireEvent.change(await editor(), { target: { value: '"Anna"' } });

    await openKey('note');
    await waitFor(async () => expect((await editor()).value).toBe('x'));
    await openKey('json:ann');
    await waitFor(async () => expect((await editor()).value).toBe('"Anna"'));
    expect(input('redis-json-path').value).toBe('$.name');
    fireEvent.change(await editor(), { target: { value: '"Annie"' } });
    fireEvent.click(screen.getByTestId('redis-key-save'));
    await waitFor(() => expect(redis.requests('redis:save-key')).toHaveLength(1));
    expect(redis.requests('redis:save-key')[0]).toMatchObject({
      edits: [{ kind: 'json.set', path: '$.name', value: '"Annie"', expected: '["Ann"]' }]
    });
  });

  it('closes the detail with its button after a menu was closed with Escape', async () => {
    render(tab('escape'));
    fireEvent.contextMenu(await waitFor(() => nameCell('note')));
    const item = await screen.findByText('Copy name');
    fireEvent.keyDown(item, { key: 'Escape' });
    await openKey('note');
    fireEvent.click(screen.getByTestId('redis-key-close'));
    await waitFor(() => expect(screen.queryByTestId('redis-key-save-bar')).toBeNull());
  });

  it('says so when the key changed on the server, and saves nothing', async () => {
    render(tab('conflict'));
    await openKey('note');
    fireEvent.change(await screen.findByLabelText('Value'), { target: { value: 'at nine' } });
    const answer = redis.invoke.getMockImplementation();
    redis.invoke.mockImplementation((channel, req) =>
      channel === 'redis:save-key'
        ? Promise.reject(new Error(REDIS_CONFLICT_MESSAGE))
        : (answer?.(channel, req) ?? Promise.resolve())
    );
    fireEvent.click(screen.getByTestId('redis-key-save'));
    fireEvent.click(await screen.findByTestId('redis-key-reload-discard'));
    await waitFor(() => expect(screen.queryByTestId('redis-key-save-error')).toBeNull());
    expect((screen.getByLabelText('Value') as HTMLTextAreaElement).value).toBe('open at eight');
  });

  it('deletes the open key after it asked, and closes its detail', async () => {
    render(tab('delete'));
    await openKey('note');
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByLabelText('Delete key'));
    await act(async () => undefined);
    expect(redis.keys.has('note')).toBe(true);
    fireEvent.click(screen.getByLabelText('Delete key'));
    await waitFor(() => expect(names()).toEqual(['cart:1', 'cart:2']));
    expect(screen.queryByTestId('redis-key-detail')).toBeNull();
  });

  it('moves a key to a tab of its own', async () => {
    render(tab('own-tab'));
    await openKey('cart:1');
    fireEvent.click(screen.getByTestId('redis-key-open-tab'));
    expect(openRedisKeyTab).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'c1', database: 0, type: 'hash' })
    );
    await waitFor(() => expect(screen.queryByTestId('redis-key-detail')).toBeNull());
  });

  it('makes a new key, puts it on top and opens it', async () => {
    render(tab('new'));
    fireEvent.mouseDown(await waitFor(() => nameCell('cart:1')));
    fireEvent.click(screen.getByTestId('redis-keys-new-key'));
    fireEvent.change(input('redis-edit-new-key-name'), { target: { value: 'promo' } });
    fireEvent.change(input('redis-edit-new-key-first'), { target: { value: 'cookie' } });
    fireEvent.change(input('redis-edit-new-key-ttl'), { target: { value: 'soon' } });
    fireEvent.click(screen.getByTestId('redis-new-key-create'));
    expect(redis.requests('redis:create-key')).toHaveLength(0);
    fireEvent.change(input('redis-edit-new-key-ttl'), { target: { value: '30m' } });
    fireEvent.click(screen.getByTestId('redis-new-key-create'));
    await waitFor(() => expect(names()[0]).toBe('promo'));
    expect(redis.requests('redis:create-key')).toEqual([
      expect.objectContaining({ ttlMs: '1800000' })
    ]);
    expect(((await screen.findByTestId('redis-key-name')) as HTMLInputElement).value).toBe('promo');
  });

  it('offers no change on a read-only connection', async () => {
    render(tab('read-only', true));
    fireEvent.doubleClick(await waitFor(() => nameCell('note')));
    await screen.findByLabelText('Value');
    expect(input('redis-key-name').readOnly).toBe(true);
    for (const testId of ['redis-keys-new-key', 'redis-key-save-bar', 'redis-key-delete']) {
      expect(screen.queryByTestId(testId)).toBeNull();
    }
  });
});
