// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const load = async () => {
  vi.resetModules();
  return import('./collectionViews.store');
};

beforeEach(() => localStorage.clear());

it('remembers the environment, the open request and the closed folders for the next start', async () => {
  const before = await load();
  before.chooseEnvironment('c1', 'e1');
  before.selectItem('c1', 'r1', { isRequest: true });
  before.selectItem('c1', 'f1', { isRequest: false });
  before.setExpanded('c1', ['f1'], false);

  const after = await load();
  expect(after.getCollectionView('c1')).toEqual({
    environmentId: 'e1',
    selectedId: 'f1',
    requestId: 'r1',
    collapsedIds: ['f1']
  });
  expect(after.getCollectionView('c2')).toEqual({ collapsedIds: [] });

  after.dropCollectionView('c1');
  expect((await load()).getCollectionView('c1')).toEqual({ collapsedIds: [] });
});

it('starts anew from a stored view that is damaged', async () => {
  localStorage.setItem('darang:http:collection:c1', '{');
  localStorage.setItem('darang:http:collection:c2', '{"environmentId":3,"collapsedIds":["a",1]}');
  const views = await load();
  expect(views.getCollectionView('c1')).toEqual({ collapsedIds: [] });
  expect(views.getCollectionView('c2')).toEqual({ collapsedIds: ['a'] });
});
