import { create } from 'zustand';

/**
 * The Kubernetes tabs that hold a live shell (`shell`: a container's exec, `terminal`: the cluster's local terminal),
 * by tab id. The page sets its entry while its session runs and removes it when the session ends or the page goes away,
 * so closing the tab can ask first (`guardKubeStreamClose`): it kills whatever is running in there, silently otherwise.
 */
interface KubeLiveStreamsState {
  live: Record<string, 'shell' | 'terminal'>;
  setLive: (tabId: string, kind: 'shell' | 'terminal' | null) => void;
}

export const useKubeLiveStreamsStore = create<KubeLiveStreamsState>(set => ({
  live: {},
  setLive: (tabId, kind) =>
    set(s => {
      if ((s.live[tabId] ?? null) === kind) return s;
      const live = { ...s.live };
      if (kind) live[tabId] = kind;
      else delete live[tabId];
      return { live };
    })
}));
