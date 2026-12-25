import type { KindItem, KindItemsDef } from '@host/renderer/kindItems';
import { environmentWords, includesQuery } from '@host/renderer/homeSearch';
import type { HttpEnvironmentSummary } from '../shared/environmentSummary';
import { useEnvironmentsStore } from './environments.store';

/** Name, base URL, tag, or the word "http", which lists every environment. */
export function environmentMatches(environment: HttpEnvironmentSummary, query: string): boolean {
  return (
    includesQuery(
      [environment.name, environment.baseUrl, ...environmentWords(environment.environment)],
      query
    ) || 'http'.startsWith(query)
  );
}

function toItem(environment: HttpEnvironmentSummary): KindItem {
  return {
    id: environment.id,
    name: environment.name,
    detail: environment.baseUrl,
    projects: environment.projects,
    environment: environment.environment,
    locked: environment.problem !== undefined,
    route: environment.network.route,
    matches: query => environmentMatches(environment, query)
  };
}

let cached: { environments: HttpEnvironmentSummary[]; items: readonly KindItem[] } | undefined;

/** The saved environments for Home, the navigator and the assistant: the same list until one changes. */
export const environmentItems: KindItemsDef = {
  getItems: () => {
    const { environments } = useEnvironmentsStore.getState();
    if (cached?.environments !== environments) {
      cached = { environments, items: environments.map(toItem) };
    }
    return cached.items;
  },
  subscribe: onChange => useEnvironmentsStore.subscribe(onChange),
  load: () => useEnvironmentsStore.getState().load(),
  setProjects: (id, projects) => useEnvironmentsStore.getState().setProjects(id, projects)
};
