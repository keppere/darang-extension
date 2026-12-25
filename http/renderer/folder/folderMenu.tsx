import { FolderInput, FolderOutput, FolderSync, FolderX } from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import {
  connectToFolder,
  disconnectFolder,
  openFolderPlan,
  openFromFolder,
  useFolderStore
} from './folder.store';

interface FolderAction {
  label: string;
  onClick: () => void;
}

const isLinked = (collectionId: string): boolean =>
  Object.hasOwn(useFolderStore.getState().links, collectionId);

const connecting = (collectionId: string): FolderAction => ({
  label: 'Connect to a Folder…',
  onClick: () => void connectToFolder(collectionId)
});
const writing = (collectionId: string): FolderAction => ({
  label: 'Write to the Folder…',
  onClick: () => void openFolderPlan(collectionId, 'write')
});
const reading = (collectionId: string): FolderAction => ({
  label: 'Read from the Folder…',
  onClick: () => void openFolderPlan(collectionId, 'read')
});

/** For the menu of a document where it is listed. */
export const folderFileActions = (collectionId: string): FolderAction[] =>
  isLinked(collectionId)
    ? [writing(collectionId), reading(collectionId)]
    : [connecting(collectionId)];

/** For the menu of an open collection. */
export function collectionFolderItems(collectionId: string): MenuItem[] {
  const opening: MenuItem = {
    label: 'Open a Collection from a Folder…',
    icon: <FolderInput size={13} />,
    onClick: () => void openFromFolder()
  };
  if (!isLinked(collectionId)) {
    return [{ ...connecting(collectionId), icon: <FolderSync size={13} /> }, opening];
  }
  return [
    { ...writing(collectionId), icon: <FolderOutput size={13} /> },
    { ...reading(collectionId), icon: <FolderInput size={13} /> },
    {
      label: 'Disconnect from the Folder',
      icon: <FolderX size={13} />,
      onClick: () => void disconnectFolder(collectionId)
    },
    opening
  ];
}
