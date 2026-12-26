import { useMemo } from 'react';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { chooseItemEnvironment, findItem } from '@ext/http/shared/collectionEdits';
import { environmentAbove } from '@ext/http/shared/itemEnvironment';
import { EnvironmentSelect } from '../EnvironmentSelect';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { editCollection } from './collections.store';
import { useCollectionView } from './collectionViews.store';
import { sourceText } from './itemEnvironments';

export interface ItemEnvironmentPickerProps {
  collectionId: string;
  collection: HttpCollection;
  /** A request or a folder. */
  itemId: string;
}

/** The environment a request or a folder names itself. It is a part of the collection, and so the same on every device. */
export function ItemEnvironmentPicker({
  collectionId,
  collection,
  itemId
}: ItemEnvironmentPickerProps) {
  const { environmentId: outerId } = useCollectionView(collectionId);
  const environments = useEnvironmentsStore(s => s.environments);
  const hasLoaded = useEnvironmentsStore(s => s.hasLoaded);
  const above = useMemo(
    () => environmentAbove(collection, itemId, outerId),
    [collection, itemId, outerId]
  );
  const item = findItem(collection, itemId);
  const ownId = item?.kind === 'unsupported' ? undefined : item?.environment?.environmentId;
  const nameAbove =
    above.environmentId === undefined
      ? 'no environment'
      : (findEnvironment(environments, above.environmentId)?.name ??
        (hasLoaded ? 'missing here' : '…'));
  return (
    <EnvironmentSelect
      label="Environment"
      data-testid="http-item-environment"
      environmentId={ownId}
      noneLabel={`As ${sourceText(above.source)} says (${nameAbove})`}
      missingLabel="Not on this device"
      onChoose={id =>
        editCollection(collectionId, current => chooseItemEnvironment(current, itemId, id))
      }
    />
  );
}
