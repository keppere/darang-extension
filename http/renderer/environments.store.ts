import { create } from 'zustand';
import { extensionIpcAvailable } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import { forgetConnection } from '@host/renderer/recentConnections';
import type {
  HttpEnvironmentChange,
  HttpEnvironmentSummary,
  ProjectLink
} from '../shared/environmentSummary';
import { httpApi } from './http.api';

const log = rootLog.child('http-environments');

interface EnvironmentsStore {
  environments: HttpEnvironmentSummary[];
  /** Before that, an environment that is not listed may still be there. */
  hasLoaded: boolean;
  /** Never rejects. */
  load: () => Promise<void>;
  /** Resolves to the environment's id. */
  save: (change: HttpEnvironmentChange) => Promise<string>;
  setProjects: (id: string, projects: ProjectLink[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** The latest load wins: an earlier one that ends later is out of date, or another account's. */
let latestLoad = 0;

/** The saved HTTP environments, without their secret values. */
export const useEnvironmentsStore = create<EnvironmentsStore>((set, get) => ({
  environments: [],
  hasLoaded: false,

  load: async () => {
    // No bridge (unit tests, a preload from an older build): nothing to load.
    if (!extensionIpcAvailable()) return;
    const thisLoad = ++latestLoad;
    try {
      const environments = await httpApi.listEnvironments();
      if (thisLoad !== latestLoad) return;
      set({
        environments: [...environments].sort((a, b) => a.name.localeCompare(b.name)),
        hasLoaded: true
      });
    } catch (err) {
      // Show nothing rather than what belongs to whoever was signed in before.
      log.error('Failed to load HTTP environments', err);
      if (thisLoad === latestLoad) set({ environments: [], hasLoaded: false });
    }
  },

  save: async change => {
    const { id } = await httpApi.saveEnvironment(change);
    await get().load();
    return id;
  },

  setProjects: async (id, projects) => {
    await httpApi.setEnvironmentProjects(id, projects);
    await get().load();
  },

  remove: async id => {
    await httpApi.removeEnvironment(id);
    // Its id would otherwise take a slot in Home's Recent list.
    forgetConnection(id);
    await get().load();
  }
}));

export const findEnvironment = (
  environments: readonly HttpEnvironmentSummary[],
  id: string
): HttpEnvironmentSummary | undefined => environments.find(environment => environment.id === id);
