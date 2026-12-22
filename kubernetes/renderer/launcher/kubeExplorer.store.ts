import { create } from 'zustand';

interface KubeExplorerState {
  /** The clusters whose trees are open in the Explorer, in the order they were opened. */
  open: string[];
  toggle: (clusterId: string) => void;
}

/** Which Kubernetes clusters the Explorer has open. A store so it outlives the launcher closing. */
export const useKubeExplorerStore = create<KubeExplorerState>(set => ({
  open: [],
  toggle: clusterId =>
    set(s => ({
      open: s.open.includes(clusterId)
        ? s.open.filter(id => id !== clusterId)
        : [...s.open, clusterId]
    }))
}));
