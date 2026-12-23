import { beforeEach, describe, expect, it } from 'vitest';
import {
  useKubeTabStatusStore,
  type KubeListStatus,
  type KubeObjectStatus
} from './kubeTabStatus.store';

const status: KubeListStatus = {
  type: 'list',
  shown: 2,
  loaded: 2,
  more: false,
  loading: false,
  live: true,
  retrying: false,
  filtered: false
};

const objectStatus: KubeObjectStatus = {
  type: 'object',
  live: true,
  reconnecting: false,
  deleted: false
};

const get = () => useKubeTabStatusStore.getState();

beforeEach(() => useKubeTabStatusStore.setState({ byTab: {} }));

describe('kubeTabStatus.store', () => {
  it('keeps a status per tab and forgets it when the tab goes', () => {
    get().publish('a', status);
    get().publish('b', { ...status, shown: 5, loaded: 5 });
    expect(get().byTab.a).toEqual(status);
    get().clear('a');
    expect(get().byTab.a).toBeUndefined();
    const tabB = get().byTab.b;
    expect(tabB?.type === 'list' && tabB.shown).toBe(5);
  });

  it('does not wake a reader when a tab says what it already said', () => {
    get().publish('a', status);
    const before = get().byTab;
    get().publish('a', { ...status });
    expect(get().byTab).toBe(before);
    get().clear('missing');
    expect(get().byTab).toBe(before);
  });

  it('supports object tab status and forgets it on clear', () => {
    get().publish('obj-1', objectStatus);
    expect(get().byTab['obj-1']).toEqual(objectStatus);

    const before = get().byTab;
    get().publish('obj-1', { ...objectStatus });
    expect(get().byTab).toBe(before);

    get().publish('obj-1', { ...objectStatus, reconnecting: true, live: false });
    expect(get().byTab['obj-1']).toEqual({
      type: 'object',
      live: false,
      reconnecting: true,
      deleted: false
    });

    get().clear('obj-1');
    expect(get().byTab['obj-1']).toBeUndefined();
  });
});
