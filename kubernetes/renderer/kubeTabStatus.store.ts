import { create } from 'zustand';

/** What a resource list tab says about itself, for the status bar. */
export interface KubeListStatus {
  type: 'list';
  /** Rows after the filter. */
  shown: number;
  /** Rows read so far. */
  loaded: number;
  /** The cluster has more than `loaded` (the next page is not read). */
  more: boolean;
  loading: boolean;
  live: boolean;
  retrying: boolean;
  filtered: boolean;
}

/** What a single object tab says about itself, for the status bar. */
export interface KubeObjectStatus {
  type: 'object';
  live: boolean;
  reconnecting: boolean;
  deleted: boolean;
}

/** One entry per kind of tab that has something to say; the others join it here. */
export type KubeTabStatus = KubeListStatus | KubeObjectStatus;

interface KubeTabStatusStore {
  /** By tab id: present while the tab is mounted. */
  byTab: Record<string, KubeTabStatus | undefined>;
  publish: (tabId: string, status: KubeTabStatus) => void;
  clear: (tabId: string) => void;
}

const same = (a: KubeTabStatus, b: KubeTabStatus): boolean => {
  if (a.type !== b.type) return false;
  if (a.type === 'list') {
    const other = b as KubeListStatus;
    return (Object.keys(a) as Array<keyof KubeListStatus>).every(k => a[k] === other[k]);
  }
  const other = b as KubeObjectStatus;
  return (Object.keys(a) as Array<keyof KubeObjectStatus>).every(k => a[k] === other[k]);
};

export const useKubeTabStatusStore = create<KubeTabStatusStore>(set => ({
  byTab: {},
  publish: (tabId, status) =>
    set(s => {
      const current = s.byTab[tabId];
      // A tab that republishes what it already said must not wake the status bar.
      return current && same(current, status) ? s : { byTab: { ...s.byTab, [tabId]: status } };
    }),
  clear: tabId =>
    set(s => {
      if (!(tabId in s.byTab)) return s;
      const byTab = { ...s.byTab };
      delete byTab[tabId];
      return { byTab };
    })
}));
