import { Select } from '@host/renderer/ui';
import { useEnvironmentsStore } from '../environments.store';
import { chooseEnvironment, useCollectionView } from './collectionViews.store';

const NO_ENVIRONMENT = 'none';

/** The environment a collection's requests are sent with, chosen on this device. */
export function EnvironmentPicker({ collectionId }: { collectionId: string }) {
  const { environmentId } = useCollectionView(collectionId);
  const environments = useEnvironmentsStore(s => s.environments);
  const isListed = environments.some(({ id }) => id === environmentId);
  return (
    <Select
      size="sm"
      aria-label="Environment"
      data-testid="http-environment-picker"
      value={isListed ? environmentId : NO_ENVIRONMENT}
      options={[
        { value: NO_ENVIRONMENT, label: 'No environment' },
        ...environments.map(({ id, name }) => ({ value: id, label: name }))
      ]}
      onChange={event => {
        const { value } = event.target;
        chooseEnvironment(collectionId, value === NO_ENVIRONMENT ? undefined : value);
      }}
    />
  );
}
