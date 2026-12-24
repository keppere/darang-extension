import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import { valueAt } from '@ext/dialect-mongodb/shared/editPlan';
import { countText } from '@ext/dialect-mongodb/shared/stagedEdits';
import { deleteRefusal, fieldRefusal, rowRefusal } from './editScope';
import type { DocumentEditing, EditMenuState } from './useDocumentEditing';

export function EditMenu({ editing }: { readonly editing: DocumentEditing }) {
  const { menu, showMenu } = editing;
  if (!menu) return null;
  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={menuItems(editing, menu)}
      onClose={() => showMenu(undefined)}
    />
  );
}

/** What cannot be done is disabled, and a line above says why. */
function menuItems(editing: DocumentEditing, { rows, path = [] }: EditMenuState): MenuItem[] {
  const [row] = rows;
  const documentReason = rows.length === 1 ? rowRefusal(editing.scope, row) : undefined;
  const items = [
    ...(rows.length === 1 ? fieldItems(editing, { rows, path }, documentReason) : []),
    ...documentItems(editing, rows, documentReason)
  ];
  return documentReason ? [{ header: true, label: documentReason }, ...items] : items;
}

function fieldItems(
  editing: DocumentEditing,
  { rows: [row], path = [] }: Pick<EditMenuState, 'rows' | 'path'>,
  documentReason: string | undefined
): MenuItem[] {
  const { scope, staged } = editing;
  if (row.document.kind !== 'document') return [];
  const value = valueAt(row.document.value, path);
  const name = path.at(-1);
  const isInArray = typeof name === 'number';
  const isContainer = value?.kind === 'object' || value?.kind === 'array';
  // Next to a plain value, inside an object or array.
  const parentPath = isContainer ? path : path.slice(0, -1);
  const isItem = valueAt(row.document.value, parentPath)?.kind === 'array';
  const reason = documentReason ?? fieldRefusal(scope, staged, row, path);
  const addReason = documentReason ?? fieldRefusal(scope, staged, row, parentPath);
  const what = isInArray ? 'Item' : 'Field';
  const add: MenuItem = {
    label: isItem ? 'Add Item…' : 'Add Field…',
    disabled: addReason !== undefined,
    onClick: () => editing.addField(row, parentPath)
  };
  if (name === undefined) return [add, { divider: true }];
  return [
    ...(reason && !documentReason ? [{ header: true, label: reason }] : []),
    {
      label: value ? 'Edit Value…' : 'Set Value…',
      disabled: reason !== undefined,
      onClick: () => editing.editValue(row, path)
    },
    ...(isInArray || !value
      ? []
      : [
          {
            label: 'Rename Field…',
            disabled: reason !== undefined,
            onClick: () => editing.renameField(row, path)
          }
        ]),
    add,
    ...(value
      ? [
          {
            label: `Remove ${what}`,
            danger: true,
            disabled: reason !== undefined,
            onClick: () => editing.removeField(row, path)
          }
        ]
      : []),
    { divider: true }
  ];
}

function documentItems(
  editing: DocumentEditing,
  rows: EditMenuState['rows'],
  documentReason: string | undefined
): MenuItem[] {
  const { scope } = editing;
  const [row] = rows;
  const staged = rows.flatMap(({ staged: document }) => (document ? [document] : []));
  const isOne = rows.length === 1;
  const remove: MenuItem = {
    label: isOne ? 'Delete Document' : `Delete ${countText(rows.length, 'Document')}`,
    danger: true,
    disabled: rows.some(each => deleteRefusal(scope, each) !== undefined),
    onClick: () => editing.deleteDocuments(rows)
  };
  const discard: MenuItem = {
    label: 'Discard Changes',
    onClick: () => staged.forEach(({ id }) => editing.stage({ type: 'discard', id }))
  };
  return [
    ...(isOne
      ? [
          {
            label: 'Edit Document as Text…',
            disabled: documentReason !== undefined,
            onClick: () => editing.editDocument(row)
          },
          {
            label: 'Duplicate Document…',
            disabled: scope.insertRefusal !== undefined || row.document.kind !== 'document',
            onClick: () => editing.duplicateDocument(row)
          }
        ]
      : []),
    remove,
    ...(staged.length > 0 ? [{ divider: true }, discard] : [])
  ];
}
