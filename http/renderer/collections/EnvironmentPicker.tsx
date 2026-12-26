import { EnvironmentSelect } from '../EnvironmentSelect';
import { chooseEnvironment, useCollectionView } from './collectionViews.store';

/** The environment a collection's requests are sent with, chosen on this device. */
export function EnvironmentPicker({ collectionId }: { collectionId: string }) {
  const { environmentId } = useCollectionView(collectionId);
  return (
    <EnvironmentSelect
      data-testid="http-environment-picker"
      environmentId={environmentId}
      noneLabel="No environment"
      missingLabel="Deleted environment"
      onChoose={id => chooseEnvironment(collectionId, id)}
    />
  );
}
