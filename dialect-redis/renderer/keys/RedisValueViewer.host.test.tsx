// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RedisBytes, RedisKeyInfo, RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';
import { RedisValueViewer } from './RedisValueViewer';
import type { RedisKeyValueState } from './useRedisKeyValue';
import type { RedisKeyEdits } from './useRedisKeyEdits';

const bytesOf = (text: string): RedisBytes => ({
  bytes: Buffer.from(text, 'utf8').toString('base64'),
  display: text,
  isUtf8: true
});

const baseInfo = (type: string, length: string | null = '1'): RedisKeyInfo => ({
  type,
  ttlMs: '-1',
  memoryBytes: null,
  encoding: null,
  length
});

const readyState = (info: RedisKeyInfo, value: RedisValuePage): RedisKeyValueState => ({
  status: 'ready',
  info,
  value,
  error: null,
  loadingMore: false,
  loadMoreError: null,
  reloadToken: 0
});

afterEach(cleanup);

describe('RedisValueViewer', () => {
  it('renders string metadata and switches between Text, JSON and Hex views', () => {
    const jsonText = '{"ok":true}';
    render(
      <RedisValueViewer
        selectedKey={bytesOf('cfg:app')}
        state={readyState(
          { type: 'string', ttlMs: '15000', memoryBytes: '128', encoding: 'embstr', length: '11' },
          { type: 'string', value: bytesOf(jsonText), totalBytes: '2097152', truncated: true }
        )}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
      />
    );

    expect(screen.getByTestId('redis-value-type').textContent).toContain('string');
    expect(screen.getByTestId('redis-value-ttl').textContent).toContain('15 s');
    expect(screen.getByTestId('redis-value-memory').textContent).toContain('128 B');
    expect(screen.getByTestId('redis-value-encoding').textContent).toContain('embstr');
    expect(screen.getByTestId('redis-value-truncated').textContent).toContain(
      'showing the first 1 MB'
    );
    expect(screen.getByTestId('redis-value-text').textContent).toBe(jsonText);

    fireEvent.click(screen.getByRole('radio', { name: 'JSON' }));
    expect(screen.getByTestId('redis-value-json').textContent).toBe('{\n  "ok": true\n}');

    fireEvent.click(screen.getByRole('radio', { name: 'Hex' }));
    expect(screen.getByTestId('redis-value-hex').textContent).toContain('00000000  7b 22 6f 6b');
  });

  it('shows not JSON when a string is not valid JSON', () => {
    render(
      <RedisValueViewer
        selectedKey={bytesOf('plain')}
        state={readyState(baseInfo('string', '5'), {
          type: 'string',
          value: bytesOf('hello'),
          totalBytes: '5',
          truncated: false
        })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('radio', { name: 'JSON' }));
    expect(screen.getByTestId('redis-value-json').textContent).toBe('not JSON');
  });

  it('renders missing and unsupported types cleanly', () => {
    const reload = vi.fn();
    const { rerender } = render(
      <RedisValueViewer
        selectedKey={bytesOf('gone')}
        state={readyState(baseInfo('none', null), { type: 'missing' })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={reload}
      />
    );
    expect(screen.getByTestId('redis-value-missing').textContent).toContain(
      'This key no longer exists'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);

    rerender(
      <RedisValueViewer
        selectedKey={bytesOf('doc')}
        state={readyState(baseInfo('ReJSON-RL', null), { type: 'other', redisType: 'ReJSON-RL' })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={reload}
      />
    );
    expect(screen.getByTestId('redis-value-other').textContent).toContain(
      'No viewer for type ReJSON-RL yet'
    );
  });

  it('renders collection count and Load more button when nextCursor is present', () => {
    const onLoadMore = vi.fn();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('hash', '2'), {
          type: 'hash',
          entries: [{ field: bytesOf('name'), value: bytesOf('Ada') }],
          length: '2',
          nextCursor: '1'
        })}
        isVisible
        onLoadMore={onLoadMore}
        onReload={vi.fn()}
      />
    );
    expect(screen.getByTestId('redis-value-count').textContent).toBe('1 of 2');
    fireEvent.click(screen.getByTestId('redis-value-load-more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});

const confirmMock = vi.hoisted(() => vi.fn<(options: unknown) => Promise<boolean>>());
vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: confirmMock, prompt: vi.fn(), alert: vi.fn(), select: vi.fn() }
}));

function fakeEdits(overrides: Partial<RedisKeyEdits> = {}): RedisKeyEdits {
  return {
    busy: false,
    error: null,
    clearError: vi.fn(),
    editValue: vi.fn(async () => ({ ok: true })),
    createKey: vi.fn(async () => ({ ok: true })),
    setTtl: vi.fn(async () => ({ ok: true })),
    renameKey: vi.fn(async () => ({ ok: true })),
    deleteKey: vi.fn(async () => ({ ok: true })),
    ...overrides
  };
}

describe('RedisValueViewer editing (R4)', () => {
  const hashPage: RedisValuePage = {
    type: 'hash',
    entries: [{ field: bytesOf('name'), value: bytesOf('Ada') }],
    length: '1',
    nextCursor: null
  };

  it('shows no edit controls on a read-only connection or without edits', () => {
    const { rerender } = render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('hash'), hashPage)}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
        edits={fakeEdits()}
        readOnly
      />
    );
    expect(screen.queryByTestId('redis-value-row-delete')).toBeNull();
    expect(screen.queryByTestId('redis-key-delete')).toBeNull();
    rerender(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('hash'), hashPage)}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
      />
    );
    expect(screen.queryByTestId('redis-value-add')).toBeNull();
  });

  it('edits a string value against what it loaded, then reloads', async () => {
    const edits = fakeEdits();
    const onReload = vi.fn();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('greeting')}
        state={readyState(baseInfo('string'), {
          type: 'string',
          value: bytesOf('hi'),
          totalBytes: '2',
          truncated: false
        })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={onReload}
        edits={edits}
      />
    );
    fireEvent.click(screen.getByTestId('redis-value-edit'));
    fireEvent.change(screen.getByTestId('redis-edit-value'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('redis-edit-save'));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    expect(edits.editValue).toHaveBeenCalledWith(bytesOf('greeting').bytes, {
      kind: 'string.set',
      value: bytesOf('hello').bytes,
      expected: bytesOf('hi').bytes
    });
    expect(screen.queryByTestId('redis-edit-dialog')).toBeNull();
  });

  it('keeps a value over 1 MB read-only', () => {
    render(
      <RedisValueViewer
        selectedKey={bytesOf('big')}
        state={readyState(baseInfo('string'), {
          type: 'string',
          value: bytesOf('x'),
          totalBytes: '2097152',
          truncated: true
        })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
        edits={fakeEdits()}
      />
    );
    expect((screen.getByTestId('redis-value-edit') as HTMLButtonElement).disabled).toBe(true);
  });

  it('adds a hash field as a new field; a conflict reloads and keeps what was typed', async () => {
    const edits = fakeEdits({
      editValue: vi.fn(async () => ({ ok: false, code: 'REDIS_CONFLICT', message: 'changed' }))
    });
    const onReload = vi.fn();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('hash'), hashPage)}
        isVisible
        onLoadMore={vi.fn()}
        onReload={onReload}
        edits={edits}
      />
    );
    fireEvent.click(screen.getByTestId('redis-value-add'));
    fireEvent.change(screen.getByTestId('redis-edit-field'), { target: { value: 'age' } });
    fireEvent.change(screen.getByTestId('redis-edit-value'), { target: { value: '36' } });
    fireEvent.click(screen.getByTestId('redis-edit-save'));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    expect(edits.editValue).toHaveBeenCalledWith(bytesOf('user:1').bytes, {
      kind: 'hash.set',
      field: bytesOf('age').bytes,
      value: bytesOf('36').bytes,
      expected: null
    });
    expect(screen.getByTestId('redis-edit-error').textContent).toContain('nothing was saved');
    expect((screen.getByTestId('redis-edit-value') as HTMLTextAreaElement).value).toBe('36');
    expect((screen.getByTestId('redis-edit-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('Close'));
    expect(screen.queryByTestId('redis-edit-dialog')).toBeNull();
  });

  it.each([
    ['', null],
    ['90', '90000']
  ])('saves the TTL %j as %j', async (typed, ttlMs) => {
    const edits = fakeEdits();
    const onReload = vi.fn();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState({ ...baseInfo('hash'), ttlMs: '3600000' }, hashPage)}
        isVisible
        onLoadMore={vi.fn()}
        onReload={onReload}
        edits={edits}
      />
    );
    fireEvent.click(screen.getByTestId('redis-key-ttl'));
    const input = screen.getByTestId('redis-edit-ttl') as HTMLInputElement;
    expect(input.value).toBe('3600');
    fireEvent.change(input, { target: { value: 'soon' } });
    fireEvent.click(screen.getByTestId('redis-edit-save'));
    expect(edits.setTtl).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.click(screen.getByTestId('redis-edit-save'));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    expect(edits.setTtl).toHaveBeenCalledWith(bytesOf('user:1').bytes, ttlMs);
    expect(screen.queryByTestId('redis-edit-dialog')).toBeNull();
  });

  it('focuses the value and saves with Ctrl+Enter', async () => {
    const edits = fakeEdits();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('string'), {
          type: 'string',
          value: bytesOf('v1'),
          totalBytes: '2',
          truncated: false
        })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
        edits={edits}
      />
    );
    fireEvent.click(screen.getByTestId('redis-value-edit'));
    const input = screen.getByTestId('redis-edit-value');
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: 'v2' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(edits.editValue).toHaveBeenCalled());
  });

  it('shows the digits of a large number in the JSON view', () => {
    render(
      <RedisValueViewer
        selectedKey={bytesOf('order')}
        state={readyState(baseInfo('string'), {
          type: 'string',
          value: bytesOf('{"id":12345678901234567890}'),
          totalBytes: '27',
          truncated: false
        })}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('JSON'));
    expect(screen.getByTestId('redis-value-json').textContent).toContain('12345678901234567890');
  });

  it('deletes the key after confirming', async () => {
    confirmMock.mockResolvedValueOnce(true);
    const edits = fakeEdits();
    const onKeyDeleted = vi.fn();
    render(
      <RedisValueViewer
        selectedKey={bytesOf('user:1')}
        state={readyState(baseInfo('hash'), hashPage)}
        isVisible
        onLoadMore={vi.fn()}
        onReload={vi.fn()}
        edits={edits}
        onKeyDeleted={onKeyDeleted}
      />
    );
    fireEvent.click(screen.getByTestId('redis-key-delete'));
    await waitFor(() => expect(onKeyDeleted).toHaveBeenCalled());
    expect(edits.deleteKey).toHaveBeenCalledWith(bytesOf('user:1').bytes);
  });
});
