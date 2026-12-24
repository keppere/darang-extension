import { createElement } from 'react';
import { FileDown, FileUp } from 'lucide-react';
import type { DatabaseMenuContext, OwnItemsContext } from '@host/renderer/explorerMenus';
import type { MenuItem } from '@host/renderer/ui';
import { serverPlaceRefusal } from '@ext/dialect-mongodb/shared/transfer/importTarget';
import { openExportDialog, openImportDialog } from './transferDialog.store';

const ICON = { size: 14, 'aria-hidden': true } as const;

/** Import and export in the menu of a collection; a view can only be exported. */
export function transferTableItems(context: OwnItemsContext): MenuItem[] {
  const { connectionId, database, kind, itemName, isReadOnly, readOnlySuffix } = context;
  const subject = { connectionId, database, collection: itemName };
  const exportItem: MenuItem = {
    label: 'Export Documents…',
    icon: createElement(FileDown, ICON),
    onClick: () => openExportDialog(subject)
  };
  if (kind === 'view' || serverPlaceRefusal(database, itemName)) return [exportItem];
  const importItem: MenuItem = {
    label: `Import Documents…${isReadOnly ? readOnlySuffix : ''}`,
    icon: createElement(FileUp, ICON),
    disabled: isReadOnly,
    onClick: () => openImportDialog(subject)
  };
  return [importItem, exportItem];
}

export function transferDatabaseItems(context: DatabaseMenuContext): MenuItem[] {
  const { deps, database, isReadOnly, readOnlySuffix } = context;
  if (serverPlaceRefusal(database)) return [];
  return [
    {
      label: `Import into New Collection…${isReadOnly ? readOnlySuffix : ''}`,
      icon: createElement(FileUp, ICON),
      disabled: isReadOnly,
      onClick: () => openImportDialog({ connectionId: deps.connectionId, database })
    }
  ];
}
