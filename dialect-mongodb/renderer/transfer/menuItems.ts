import { createElement } from 'react';
import { FileDown, FileUp } from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import { serverPlaceRefusal } from '@ext/dialect-mongodb/shared/transfer/importTarget';
import type { MongoCollectionRef } from '../collectionTabs';
import { openExportDialog, openImportDialog } from './transferDialog.store';

const ICON = { size: 14, 'aria-hidden': true } as const;

/** What the label of an item that changes something ends with, where nothing may be changed. */
export const READ_ONLY_SUFFIX = ' (This connection is read-only)';

const importItem = (label: string, isReadOnly: boolean, open: () => void): MenuItem => ({
  label: isReadOnly ? `${label}${READ_ONLY_SUFFIX}` : label,
  icon: createElement(FileUp, ICON),
  disabled: isReadOnly,
  onClick: () => (isReadOnly ? undefined : open())
});

/** Import and export in the menu of a collection; a view can only be exported. */
export function transferCollectionItems(
  collection: MongoCollectionRef,
  { isView, isReadOnly }: { readonly isView: boolean; readonly isReadOnly: boolean }
): MenuItem[] {
  const exportItem: MenuItem = {
    label: 'Export Documents…',
    icon: createElement(FileDown, ICON),
    onClick: () => openExportDialog(collection)
  };
  if (isView || serverPlaceRefusal(collection.database, collection.collection)) return [exportItem];
  return [
    importItem('Import Documents…', isReadOnly, () => openImportDialog(collection)),
    exportItem
  ];
}

export function transferDatabaseItems(
  place: { readonly connectionId: string; readonly database: string },
  isReadOnly: boolean
): MenuItem[] {
  if (serverPlaceRefusal(place.database)) return [];
  return [importItem('Import into New Collection…', isReadOnly, () => openImportDialog(place))];
}
