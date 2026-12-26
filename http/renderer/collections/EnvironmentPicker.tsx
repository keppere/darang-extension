import { Select } from '@host/renderer/ui';
import { newConnectionOfKind } from '@host/renderer/uiState';
import { editEnvironment } from '../environmentMenu';
import { environmentOption } from '../environmentOption';
import { useEnvironmentsStore } from '../environments.store';
import { chooseEnvironment, useCollectionView } from './collectionViews.store';

const NO_ENVIRONMENT = 'none';
const GONE = 'gone';
const NEW = 'new';
const EDIT = 'edit';

/** The environment a collection's requests are sent with, chosen on this device. */
export function EnvironmentPicker({ collectionId }: { collectionId: string }) {
  const { environmentId } = useCollectionView(collectionId);
  const environments = useEnvironmentsStore(s => s.environments);
  const hasLoaded = useEnvironmentsStore(s => s.hasLoaded);
  const isListed = environments.some(({ id }) => id === environmentId);
  const isGone = hasLoaded && environmentId !== undefined && !isListed;
  return (
    <Select
      size="sm"
      aria-label="Environment"
      data-testid="http-environment-picker"
      value={isListed ? environmentId : isGone ? GONE : NO_ENVIRONMENT}
      options={[
        ...(isGone ? [{ value: GONE, label: 'Deleted environment' }] : []),
        { value: NO_ENVIRONMENT, label: 'No environment' },
        ...environments.map(environmentOption),
        { value: NEW, label: 'New environment…' },
        ...(isListed ? [{ value: EDIT, label: 'Edit…' }] : [])
      ]}
      onChange={event => {
        const { value } = event.target;
        if (value === GONE) return;
        if (value === NEW) {
          newConnectionOfKind('http');
          return;
        }
        if (value === EDIT) {
          if (environmentId !== undefined) void editEnvironment(environmentId);
          return;
        }
        chooseEnvironment(collectionId, value === NO_ENVIRONMENT ? undefined : value);
      }}
    />
  );
}
