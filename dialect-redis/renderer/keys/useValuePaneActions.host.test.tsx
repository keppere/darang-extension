// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RedisBytes, RedisKeyInfo, RedisValuePage } from '@ext/dialect-redis/shared/redisKeys';
import type { RedisEditOutcome, RedisKeyEdits } from './useRedisKeyEdits';

vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: () => Promise.resolve(true), prompt: vi.fn() }
}));

const { useValuePaneActions } = await import('./useValuePaneActions');

const bytes = (text: string): RedisBytes => ({ bytes: btoa(text), display: text, isUtf8: true });

function fakeEdits(outcome: RedisEditOutcome): RedisKeyEdits {
  const settle = () => vi.fn(() => Promise.resolve(outcome));
  return {
    busy: false,
    error: null,
    clearError: vi.fn(),
    editValue: settle(),
    createKey: settle(),
    setTtl: settle(),
    renameKey: settle(),
    deleteKey: settle()
  };
}

describe('useValuePaneActions', () => {
  it('never saves a form again after a conflict, and leaves one closed meanwhile closed', async () => {
    const edits = fakeEdits({ ok: false, code: 'REDIS_CONFLICT' });
    const value: RedisValuePage = {
      type: 'string',
      value: bytes('v'),
      totalBytes: '1',
      truncated: false
    };
    const { result } = renderHook(() =>
      useValuePaneActions({ selectedKey: bytes('k'), info: null, value, edits, onReload: vi.fn() })
    );
    act(() => result.current.editString());
    for (let i = 0; i < 2; i++) await act(() => result.current.submitForm({ value: 'bWluZQ==' }));
    expect(edits.editValue).toHaveBeenCalledTimes(1);
    expect(result.current.openForm?.isOutdated).toBe(true);

    act(() => result.current.editString());
    await act(async () => {
      const saving = result.current.submitForm({ value: 'bWluZQ==' });
      result.current.closeForm();
      await saving;
    });
    expect(result.current.openForm).toBeNull();
  });

  it.each([
    ['hash', '1', 1],
    ['hash', '2', 0],
    ['stream', '1', 0]
  ])('deleting an entry of a %s of %s drops the key %i times', async (type, length, drops) => {
    const onKeyDeleted = vi.fn();
    const info: RedisKeyInfo = { type, ttlMs: '-1', memoryBytes: null, encoding: null, length };
    const edits = fakeEdits({ ok: true });
    const { result } = renderHook(() =>
      useValuePaneActions({
        selectedKey: bytes('k'),
        info,
        value: null,
        edits,
        onReload: vi.fn(),
        onKeyDeleted
      })
    );
    await act(() =>
      result.current.deleteEntry(
        type === 'stream'
          ? { type: 'stream', id: '1-0' }
          : { type: 'hash', field: bytes('f'), value: bytes('v') }
      )
    );
    expect(edits.editValue).toHaveBeenCalled();
    expect(onKeyDeleted).toHaveBeenCalledTimes(drops);
  });
});
