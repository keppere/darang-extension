// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NO_REDIS_MODULE_FEATURES,
  type RedisModuleFeatures
} from '@ext/dialect-redis/shared/redisModules';

const invokeMock = vi.fn();
const confirmMock = vi.fn(() => Promise.resolve(true));

vi.mock('@host/renderer/ipc', () => ({
  extensionInvoke: (channel: string, req: unknown) => invokeMock(channel, req)
}));
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: () => confirmMock(), prompt: vi.fn() }
}));

const { RedisOtherValue } = await import('./RedisJsonViewer');

const ALL: RedisModuleFeatures = {
  jsonGet: true,
  jsonSet: true,
  jsonDel: true,
  searchList: true,
  searchInfo: true,
  search: true,
  aggregate: true
};
const key = Buffer.from('doc').toString('base64');
let connection = 0;

function setup(features: RedisModuleFeatures, docs: Record<string, string | null>) {
  invokeMock.mockImplementation((channel: string, req: { path?: string }) => {
    if (channel === 'redis:module-features') return Promise.resolve(features);
    if (channel === 'redis:json-get') {
      const json = docs[req.path ?? '$'];
      return Promise.resolve(json == null ? null : { path: req.path, json });
    }
    return Promise.resolve({ applied: true });
  });
  // Features are cached per connection, so each test uses its own.
  const connectionId = `c${++connection}`;
  const onKeyChanged = vi.fn();
  render(
    <StrictMode>
      <RedisOtherValue
        redisType="ReJSON-RL"
        target={{ connectionId, database: 2, key }}
        editable
        onKeyChanged={onKeyChanged}
      />
    </StrictMode>
  );
  return { connectionId, onKeyChanged };
}

describe('RedisOtherValue', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    confirmMock.mockClear();
  });
  afterEach(cleanup);

  it('says there is no viewer for a type it does not know', () => {
    render(
      <RedisOtherValue redisType="TSDB-TYPE" target={undefined} editable onKeyChanged={vi.fn()} />
    );
    expect(screen.getByTestId('redis-value-other').textContent).toContain('TSDB-TYPE');
  });

  it('keeps the plain message where the server has no JSON.GET', async () => {
    setup(NO_REDIS_MODULE_FEATURES, {});
    expect(await screen.findByTestId('redis-value-other')).toBeTruthy();
  });

  it('shows the document pretty-printed and reads another path', async () => {
    setup(ALL, { $: '[{"a":1}]', '$.a': '[1]' });
    const text = await screen.findByTestId('redis-json-text');
    expect(text.textContent).toContain('"a": 1');
    fireEvent.change(screen.getByTestId('redis-json-path'), { target: { value: '$.a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));
    await waitFor(() =>
      expect(screen.getByTestId('redis-json-text').textContent).toBe('[\n  1\n]')
    );
  });

  it('saves an edit with what it loaded, so a change made elsewhere is refused', async () => {
    const { connectionId } = setup(ALL, { $: '[{"a":1}]' });
    fireEvent.click(await screen.findByTestId('redis-json-edit'));
    const value = screen.getByTestId('redis-json-value') as HTMLTextAreaElement;
    expect(value.value).toBe('{\n  "a": 1\n}');
    fireEvent.change(value, { target: { value: 'not json' } });
    fireEvent.click(screen.getByTestId('redis-json-save'));
    expect((await screen.findByTestId('redis-json-edit-error')).textContent).toContain(
      'not valid JSON'
    );

    fireEvent.change(value, { target: { value: '{"a":2}' } });
    fireEvent.click(screen.getByTestId('redis-json-save'));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('redis:json-set', {
        connectionId,
        database: 2,
        key,
        path: '$',
        value: '{"a":2}',
        expected: '[{"a":1}]'
      })
    );
  });

  it('opens and saves a large number with all its digits', async () => {
    setup(ALL, { $: '[{"id":12345678901234567890,"price":1.0,"n":1}]' });
    fireEvent.click(await screen.findByTestId('redis-json-edit'));
    const input = screen.getByTestId('redis-json-value') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: input.value.replace('"n": 1', '"n": 2') } });
    fireEvent.click(screen.getByTestId('redis-json-save'));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'redis:json-set',
        expect.objectContaining({
          value: '{\n  "id": 12345678901234567890,\n  "price": 1.0,\n  "n": 2\n}'
        })
      )
    );
  });

  it('deletes the whole document after a confirmation and tells the key list', async () => {
    const { onKeyChanged } = setup(ALL, { $: '[{"a":1}]' });
    fireEvent.click(await screen.findByTestId('redis-json-delete'));
    await waitFor(() => expect(onKeyChanged).toHaveBeenCalled());
    expect(confirmMock).toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith(
      'redis:json-del',
      expect.objectContaining({ path: '$' })
    );
  });

  it('offers no edit or delete where the server lacks JSON.SET and JSON.DEL', async () => {
    setup({ ...ALL, jsonSet: false, jsonDel: false }, { $: '[1]' });
    await screen.findByTestId('redis-json-text');
    expect(screen.queryByTestId('redis-json-edit')).toBeNull();
    expect(screen.queryByTestId('redis-json-delete')).toBeNull();
  });
});
