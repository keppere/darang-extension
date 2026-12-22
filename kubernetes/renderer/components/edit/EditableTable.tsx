import { useMemo, type ReactNode } from 'react';
import { REMOVE } from '@ext/kubernetes/renderer/editing';
import {
  listAdd,
  listEdit,
  listModel,
  listRemove,
  listRestore,
  type ModelRow
} from '@ext/kubernetes/renderer/editing/gridModel';
import type { OverviewTable, OverviewTableEdit } from '@ext/kubernetes/renderer/overview/types';
import type { KubeGridColumn } from '../KubeGrid';
import { EditableGrid, type EditableColumn } from './EditableGrid';
import { useOverviewEdit, type OverviewEditController } from './editContext';

/**
 * A table of an object page whose lines can be changed: `KubeGrid` in CRUD mode over the page's draft. Every change writes the new
 * whole list into the draft (so a line is never addressed by a position that an earlier change moved). Without an edit controller, or
 * while editing is off, it draws `idle` (the read-only grid).
 */
export function EditableTable(props: {
  table: OverviewTable;
  edit: OverviewTableEdit;
  /** The section's name, for the accessible names of the table's buttons. */
  label?: string;
  clusterId: string;
  namespace?: string;
  /** The read-only drawing of the same table. */
  idle: ReactNode;
  emptyText?: string;
}) {
  const controller = useOverviewEdit();
  if (!controller || !controller.enabled) return <>{props.idle}</>;
  return <EditableTableBody {...props} controller={controller} />;
}

function EditableTableBody({
  table,
  edit,
  label = 'rows',
  clusterId,
  namespace,
  controller,
  emptyText
}: {
  table: OverviewTable;
  edit: OverviewTableEdit;
  label?: string;
  clusterId: string;
  namespace?: string;
  controller: OverviewEditController;
  emptyText?: string;
}) {
  const liveRaw = controller.liveAt(edit.path);
  const liveItems = useMemo<unknown[]>(() => (Array.isArray(liveRaw) ? liveRaw : []), [liveRaw]);
  const nowRaw = controller.valueAt(edit.path);
  // The draft's list: a new array only when it was edited.
  const items = useMemo<unknown[]>(
    () => (Array.isArray(nowRaw) ? nowRaw : nowRaw === REMOVE ? [] : liveItems),
    [nowRaw, liveItems]
  );
  const model = useMemo(
    () => listModel(table, edit, liveItems, items),
    [table, edit, liveItems, items]
  );

  const columns = useMemo<KubeGridColumn[]>(
    () => table.headers.map((h, i) => ({ name: h, kind: table.kinds?.[i] ?? 'text' })),
    [table]
  );
  const editable = useMemo(() => {
    const byHeader: Record<string, EditableColumn | undefined> = {};
    table.headers.forEach((header, i) => {
      const col = edit.columns[i];
      if (col) byHeader[header] = { control: col.control };
    });
    return byHeader;
  }, [table.headers, edit.columns]);

  const write = (next: unknown[]) =>
    controller.set({ path: edit.path, control: { type: 'list' } }, next);

  return (
    <EditableGrid
      label={label}
      columns={columns}
      rows={model.rows}
      editable={editable}
      clusterId={clusterId}
      namespace={namespace}
      dirty={controller.isDirty(edit.path)}
      emptyText={emptyText ?? (label ? `No ${label.toLowerCase()}` : 'No items')}
      onEdit={(row: ModelRow, column, value) => {
        const col = edit.columns[table.headers.indexOf(column)];
        if (col) write(listEdit(items, row, col.field, value));
      }}
      onAdd={edit.addable ? () => write(listAdd(items, edit)) : undefined}
      onRemove={edit.removable ? rows => write(listRemove(items, rows)) : undefined}
      onRestore={
        edit.removable ? rows => write(listRestore(items, liveItems, rows, edit)) : undefined
      }
      onRevert={() => controller.revert(edit.path)}
    />
  );
}
