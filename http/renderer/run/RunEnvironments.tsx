import { NOT_ON_THIS_DEVICE, resolveItemEnvironment } from '@ext/http/shared/itemEnvironment';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import type { PlannedRequest } from '@ext/http/shared/run/runPlan';
import { isProduction } from '../request/confirmChange';
import { EnvironmentBadge } from '../EnvironmentBadge';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';

export interface RunEnvironmentsProps {
  collection: HttpCollection;
  /** The ones that will run. */
  requests: readonly PlannedRequest[];
  /** The environment of the collection. */
  outerId: string | undefined;
  iterations: number;
}

/** Before a run: which of its requests go to another environment than the collection's, as they or their folders say. */
export function RunEnvironments({
  collection,
  requests,
  outerId,
  iterations
}: RunEnvironmentsProps) {
  const environments = useEnvironmentsStore(s => s.environments);
  const hasLoaded = useEnvironmentsStore(s => s.hasLoaded);
  const counts = new Map<string, number>();
  for (const { item } of requests) {
    const { environmentId } = resolveItemEnvironment(collection, item.id, outerId);
    if (environmentId === undefined || environmentId === outerId) continue;
    counts.set(environmentId, (counts.get(environmentId) ?? 0) + iterations);
  }
  if (counts.size === 0) return null;
  return (
    <section
      aria-label="Other environments"
      data-testid="http-run-environments"
      className="flex flex-col gap-1.5 text-xs"
    >
      <h3 className="text-text-secondary m-0 font-semibold">Sent in another environment</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {[...counts].map(([id, count]) => {
          const environment = findEnvironment(environments, id);
          return (
            <li key={id} className="flex items-center gap-2">
              <span
                className={`min-w-0 truncate ${environment || !hasLoaded ? 'text-text-primary' : 'text-error'}`}
              >
                {environment?.name ?? (hasLoaded ? NOT_ON_THIS_DEVICE : '…')}
              </span>
              {isProduction(environment) && <EnvironmentBadge tag="production" />}
              <span className="text-text-muted ml-auto shrink-0">
                {`${count.toLocaleString('en')} ${count === 1 ? 'request' : 'requests'}`}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
