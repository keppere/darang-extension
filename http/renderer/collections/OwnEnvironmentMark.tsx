import type { HttpItem } from '@ext/http/shared/collection.types';
import { NOT_ON_THIS_DEVICE } from '@ext/http/shared/itemEnvironment';
import { EnvironmentBadge } from '../EnvironmentBadge';
import { useEnvironmentsStore } from '../environments.store';
import { useIsMissing } from './itemEnvironments';

/** At the end of a row of a tree: the environment that this item names itself. */
export function OwnEnvironmentMark({ item }: { item: HttpItem }) {
  const environmentId = item.kind === 'unsupported' ? undefined : item.environment?.environmentId;
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const isMissing = useIsMissing(environmentId);
  if (isMissing) {
    return (
      <span
        className="text-error shrink-0 text-[11px]"
        title="Its environment is not on this device"
      >
        {NOT_ON_THIS_DEVICE}
      </span>
    );
  }
  if (!environment) return null;
  const title = `Environment: ${environment.name}`;
  if (environment.environment === 'production') {
    return <EnvironmentBadge tag="production" title={title} />;
  }
  return (
    <span className="text-text-muted max-w-24 shrink-0 truncate text-[11px]" title={title}>
      {environment.name}
    </span>
  );
}
