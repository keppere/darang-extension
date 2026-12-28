import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/dialogs';
import { writeHostClipboardText } from '@host/renderer/uiState';
import { documentText } from '@ext/dialect-mongodb/shared/documentRows';
import { valueAt, type MongoPath } from '@ext/dialect-mongodb/shared/editPlan';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { countText } from '@ext/dialect-mongodb/shared/stagedEdits';
import { deleteRefusal, fieldRefusal, rowRefusal } from './editScope';
import { rowKey, type DocumentEditing, type EditMenuState } from './useDocumentEditing';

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
function menuItems(
  editing: DocumentEditing,
  { rows, path = [], moreItems = [] }: EditMenuState
): MenuItem[] {
  const [row] = rows;
  const documentReason = rows.length === 1 ? rowRefusal(editing.scope, row) : undefined;
  const items = [
    ...(rows.length === 1
      ? [
          {
            label: 'View Document',
            onClick: () => editing.setOpen({ key: rowKey(row), view: 'fields' })
          },
          {
            label: 'Edit Document as Text',
            disabled: documentReason !== undefined,
            onClick: () => editing.editDocument(row)
          },
          { divider: true },
          ...fieldItems(editing, { rows, path }, documentReason)
        ]
      : []),
    ...copyItems(rows, path),
    { divider: true },
    ...documentItems(editing, rows),
    ...(moreItems.length > 0 ? [{ divider: true }, ...moreItems] : [])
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
      label: value ? 'Edit Value and Type…' : 'Set Value and Type…',
      disabled: reason !== undefined,
      onClick: () => editing.editValue(row, path)
    },
    {
      label: 'Set to null',
      disabled: reason !== undefined || value?.kind === 'null',
      onClick: () => editing.setNull(row, path)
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

function copyItems(rows: EditMenuState['rows'], path: MongoPath): MenuItem[] {
  const documents = rows.flatMap(({ document }) =>
    document.kind === 'document' ? [document.value] : []
  );
  const value = rows.length === 1 && path.length > 0 && valueAt(documents[0], path);
  const copy = (text: string) => void copyText(text);
  return [
    ...(value ? [{ label: 'Copy Value', onClick: () => copy(plainText(value)) }] : []),
    {
      label:
        documents.length === 1
          ? 'Copy Document'
          : `Copy ${countText(documents.length, 'Document')}`,
      disabled: documents.length === 0,
      onClick: () => copy(documents.map(document => documentText(document, 'shell')).join('\n'))
    }
  ];
}

async function copyText(text: string): Promise<void> {
  const { success, error } = await writeHostClipboardText(text);
  if (!success) await hostDialogs.alert({ title: 'Not copied', message: error ?? 'Unknown error' });
}

/** A string without its quotes, anything else as the shell writes it. */
function plainText(value: MongoValue): string {
  return value.kind === 'string' ? value.value : shellText(value);
}

function documentItems(editing: DocumentEditing, rows: EditMenuState['rows']): MenuItem[] {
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
            label: 'Duplicate Document',
            disabled: scope.insertRefusal !== undefined || row.document.kind !== 'document',
            onClick: () => editing.duplicateDocument(row)
          }
        ]
      : []),
    remove,
    ...(staged.length > 0 ? [{ divider: true }, discard] : [])
  ];
}
