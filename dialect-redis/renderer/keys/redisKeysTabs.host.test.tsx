// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TabKindDef } from '@host/renderer/tabKinds';
import { keyOf } from './list/keyList.fixtures';

interface FakeTab {
  tabId: string;
  kind: string;
  title: string;
  payload: Record<string, unknown>;
}

let tabs: FakeTab[] = [];
const focusTab = vi.fn();
const dirty = new Map<string, boolean>();

vi.mock('@host/renderer/tabs', () => ({
  listTabs: (kind: string) => tabs.filter(tab => tab.kind === kind),
  focusTab: (id: string) => focusTab(id),
  openTab: (kind: string, payload: Record<string, unknown>, options: { title: string }) => {
    tabs.push({ tabId: `t${tabs.length + 1}`, kind, title: options.title, payload });
  },
  dropTabs: (ids: string[]) => {
    tabs = tabs.filter(tab => !ids.includes(tab.tabId));
  },
  readTabPayload: (id: string) => tabs.find(tab => tab.tabId === id)?.payload,
  updateTabPayload: (
    id: string,
    _kind: string,
    update: (payload: FakeTab['payload']) => FakeTab['payload']
  ) => {
    tabs = tabs.map(tab => (tab.tabId === id ? { ...tab, payload: update(tab.payload) } : tab));
  },
  renameTab: (id: string, title: string) => {
    tabs = tabs.map(tab => (tab.tabId === id ? { ...tab, title } : tab));
  }
}));
vi.mock('@host/renderer/objectEditors', () => ({
  setTabDirty: (id: string, isDirty: boolean) => dirty.set(id, isDirty)
}));

const { openRedisKeyTab, openRedisKeysTab, registerRedisKeyTabs } = await import('./redisKeysTabs');
const { dropDrafts, saveDraft, unsavedDrafts } = await import('./detail/redisDrafts.store');
const { announceKeyChange } = await import('./redisKeyChanges');
const { emptyDraft } = await import('./detail/redisKeyDraft');

const DB = { connectionId: 'c1', database: 0 };
const NOTE = { ...DB, key: keyOf('note') };
const CART = { ...DB, key: keyOf('cart') };
const renamed = { ...emptyDraft('string'), name: 'x' };
const kinds = new Map<string, TabKindDef<'redis-keys' | 'redis-key'>>();

beforeEach(() => {
  tabs = [];
  dirty.clear();
  let Effect: ComponentType | undefined;
  registerRedisKeyTabs({
    tabKinds: { register: (kind: TabKindDef<'redis-keys'>) => kinds.set(kind.id, kind as never) },
    appEffects: {
      register: (component: ComponentType) => {
        Effect = component;
      }
    }
  } as unknown as Parameters<typeof registerRedisKeyTabs>[0]);
  if (Effect) render(<Effect />);
});
afterEach(() => {
  cleanup();
  dropDrafts(unsavedDrafts('c1', 0).map(({ target }) => target));
  focusTab.mockClear();
});

describe('the tabs of the key browser', () => {
  it('has one table per database and one tab per key', () => {
    openRedisKeysTab(DB);
    openRedisKeysTab({ ...DB, readOnly: true });
    openRedisKeysTab({ ...DB, database: 1 });
    openRedisKeyTab({ ...NOTE, type: 'string' });
    openRedisKeyTab({ ...NOTE, type: 'string' });
    expect(tabs.map(({ title }) => title)).toEqual(['Keys', 'Keys', 'note']);
    expect(focusTab.mock.calls).toEqual([['t1'], ['t3']]);
    expect(tabs[0].payload.readOnly).toBe(true);
  });

  it('marks the tab an unsaved key belongs to', () => {
    openRedisKeysTab(DB);
    saveDraft(NOTE, renamed);
    saveDraft(CART, renamed);
    expect(dirty.get('t1')).toBe(true);
    expect(kinds.get('redis-keys')?.unsavedEdits?.count('t1')).toBe(2);
    openRedisKeyTab({ ...NOTE, type: 'string' });
    expect(dirty.get('t2')).toBe(true);
    expect(kinds.get('redis-keys')?.unsavedEdits?.count('t1')).toBe(1);
    dropDrafts([CART]);
    expect(dirty.get('t1')).toBe(false);
  });

  it('drops the changes of a tab that was closed, and leaves the others', () => {
    openRedisKeysTab(DB);
    openRedisKeyTab({ ...NOTE, type: 'string' });
    saveDraft(NOTE, renamed);
    saveDraft(CART, renamed);
    kinds.get('redis-keys')?.onClosed?.(tabs[0].payload as never, 't1');
    expect(unsavedDrafts('c1', 0).map(({ target }) => target.key.display)).toEqual(['note']);
    kinds.get('redis-key')?.onClosed?.(tabs[1].payload as never, 't2');
    expect(unsavedDrafts('c1', 0)).toEqual([]);
  });

  it('follows a renamed key, and closes the tab of a deleted one with its changes', () => {
    openRedisKeyTab({ ...NOTE, type: 'string' });
    openRedisKeyTab({ ...CART, type: 'hash' });
    announceKeyChange({ ...DB, kind: 'saved', key: keyOf('hours'), previousKey: NOTE.key });
    expect(tabs[0]).toMatchObject({ title: 'hours', payload: { key: keyOf('hours') } });
    saveDraft(CART, renamed);
    announceKeyChange({ ...DB, kind: 'deleted', keys: [CART.key] });
    expect(tabs.map(({ title }) => title)).toEqual(['hours']);
    expect(unsavedDrafts('c1', 0)).toEqual([]);
  });

  it('leaves the tab of the same name in another database alone', () => {
    openRedisKeyTab({ ...NOTE, database: 5, type: 'string' });
    announceKeyChange({ ...DB, kind: 'deleted', keys: [NOTE.key] });
    expect(tabs).toHaveLength(1);
  });
});
