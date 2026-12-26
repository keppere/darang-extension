import { FolderInput, Plus } from 'lucide-react';
import { getScopedCloudDocuments } from '@host/renderer/cloudDocuments';
import type { MenuItem } from '@host/renderer/ui';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { DEFAULT_COLLECTION_NAME } from '@ext/http/shared/singleRequests';
import { isScratch } from '../collections/collections.store';
import { CollectionIcon } from '../icons';
import type { RequestRef } from '../request/sends.store';
import { readDefaultCollection } from './defaultCollection';
import { moveRequestTo, moveRequestToNew } from './moveRequest';

/** Takes a single request to a collection, or one that is kept on this device to the others. */
export function moveToCollectionItem(ref: RequestRef): MenuItem {
  const collections = getScopedCloudDocuments()
    .filter(
      document =>
        document.type === COLLECTION_TYPE &&
        document.id !== ref.collectionId &&
        readDefaultCollection(document) === undefined
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    label: 'Move to Collection',
    icon: <FolderInput size={13} />,
    children: [
      ...(isScratch(ref.collectionId)
        ? [
            {
              label: `${DEFAULT_COLLECTION_NAME}, in no collection`,
              onClick: () => void moveRequestTo(ref)
            }
          ]
        : []),
      ...collections.map(({ id, name }) => ({
        label: name,
        icon: <CollectionIcon size={13} />,
        onClick: () => void moveRequestTo(ref, id)
      })),
      ...(collections.length > 0 ? [{ divider: true }] : []),
      {
        label: 'New Collection…',
        icon: <Plus size={13} />,
        onClick: () => void moveRequestToNew(ref)
      }
    ]
  };
}
