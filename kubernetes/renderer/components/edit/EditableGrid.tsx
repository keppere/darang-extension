import { useCallback, useMemo, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Plus, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import { parseInput } from '@ext/kubernetes/renderer/editing';
import type { ModelRow } from '@ext/kubernetes/renderer/editing/gridModel';
import type { EditControl } from '@ext/kubernetes/renderer/overview/types';
import { CRUD_ROW, KubeGrid, type KubeGridColumn, type KubeGridCrud } from '../KubeGrid';

export interface EditableColumn {
  control: EditControl;
  /** An empty cell removes the field. */
  clearable?: boolean;
}

/**
 * An object page's table that can be changed in place, on `KubeGrid`'s CRUD mode: a double click edits a cell (checked with the
 * column's control before it is taken), Add makes a row, Delete (the button, the Delete key or the right-click menu) removes the
 * selected rows, and a removed row stays on screen, struck through, until Restore or the change is applied. Nothing is sent: every
 * change is handed to the page, which writes it into its draft.
 */
export function EditableGrid({
  label,
  columns,
  rows,
  editable,
  clusterId,
  namespace,
  dirty,
  onEdit,
  onAdd,
  onRemove,
  onRestore,
  onRevert,
  emptyText = 'No items'
}: {
  /** The table's name (`Labels`, `Ports`), used in the accessible names. */
  label: string;
  columns: KubeGridColumn[];
  rows: ModelRow[];
  /** By column header; a column that is not here is read-only. */
  editable: Record<string, EditableColumn | undefined>;
  clusterId: string;
  namespace?: string;
  /** The table has edits in the draft. */
  dirty: boolean;
  /** A cell was edited and its value is valid: the value to write (or `REMOVE`). */
  onEdit: (row: ModelRow, column: string, value: unknown) => void;
  onAdd?: () => void;
  onRemove?: (rows: ModelRow[]) => void;
  onRestore?: (rows: ModelRow[]) => void;
  onRevert: () => void;
  emptyText?: string;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  const byId = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows]);
  const rowsOf = useCallback(
    (ids: string[]) => ids.map(id => byId.get(id)).filter((r): r is ModelRow => !!r),
    [byId]
  );
  const chosen = rowsOf(selected);
  const removable = chosen.filter(r => r.state !== 'deleted' && !r.locked);
  const restorable = chosen.filter(r => r.state === 'deleted');

  const gridRows = useMemo(() => rows.map(r => ({ ...r.cells, [CRUD_ROW]: r.id })), [rows]);
  const links = useMemo(() => rows.map(r => r.links), [rows]);
  const controls = useMemo(
    () => Object.fromEntries(Object.entries(editable).map(([name, e]) => [name, e?.control])),
    [editable]
  );

  const edit = useCallback(
    (rowId: string, column: string, typed: unknown) => {
      const row = byId.get(rowId);
      const spec = editable[column];
      if (!row || !spec || row.locked || row.state === 'deleted') return;
      // A checkbox reports 1 or 0; a cleared cell is null; everything else is the text the person typed.
      const text =
        spec.control.type === 'bool' && typeof typed !== 'string'
          ? String(typed === true || typed === 1)
          : typed === null || typed === undefined
            ? ''
            : String(typed);
      const parsed = parseInput(spec.control, text, { clearable: spec.clearable });
      if (!parsed.ok) {
        void hostDialogs.alert(`${column}: ${parsed.message}`);
        return;
      }
      onEdit(row, column, parsed.value);
    },
    [byId, editable, onEdit]
  );

  const openMenu = useCallback(
    (ids: string[], event: React.MouseEvent) => {
      const picked = rowsOf(ids);
      const del = picked.filter(r => r.state !== 'deleted' && !r.locked);
      const back = picked.filter(r => r.state === 'deleted');
      const items: MenuItem[] = [];
      if (onRemove && del.length > 0) {
        items.push({
          label: del.length === 1 ? 'Delete row' : `Delete ${del.length} rows`,
          icon: <Trash2 size={13} />,
          danger: true,
          onClick: () => onRemove(del)
        });
      }
      if (onRestore && back.length > 0) {
        items.push({
          label: back.length === 1 ? 'Restore row' : `Restore ${back.length} rows`,
          icon: <Undo2 size={13} />,
          onClick: () => onRestore(back)
        });
      }
      if (onAdd) {
        items.push({ label: 'Add row', icon: <Plus size={13} />, onClick: onAdd });
      }
      if (items.length > 0) setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [onAdd, onRemove, onRestore, rowsOf]
  );

  const crud = useMemo<KubeGridCrud>(() => {
    const changed = new Map<string, ReadonlySet<string>>();
    const deleted = new Set<string>();
    for (const r of rows) {
      if (r.changed.size > 0 && r.state !== 'deleted') changed.set(r.id, r.changed);
      if (r.state === 'deleted') deleted.add(r.id);
    }
    return {
      controls,
      changed,
      deleted,
      onCellEdit: edit,
      onRowMenu: openMenu,
      onSelectedRows: setSelected
    };
  }, [rows, controls, edit, openMenu]);

  return (
    <div
      className="flex flex-col gap-1.5"
      onKeyDown={e => {
        // Delete removes the selected rows, but never while a cell's own editor has the key.
        const target = e.target as HTMLElement;
        if (e.key !== 'Delete' || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
        if (onRemove && removable.length > 0) {
          e.preventDefault();
          onRemove(removable);
        }
      }}
    >
      <KubeGrid
        clusterId={clusterId}
        namespace={namespace}
        columns={columns}
        rows={gridRows}
        links={links}
        crud={crud}
        emptyText={emptyText}
      />
      <div className="flex items-center gap-2">
        {onAdd && (
          <Button size="sm" icon={<Plus size={11} />} aria-label={`Add ${label}`} onClick={onAdd}>
            Add
          </Button>
        )}
        {onRemove && removable.length > 0 && (
          <Button
            size="sm"
            icon={<Trash2 size={11} />}
            aria-label={`Delete selected ${label}`}
            onClick={() => onRemove(removable)}
          >
            Delete
          </Button>
        )}
        {onRestore && restorable.length > 0 && (
          <Button
            size="sm"
            icon={<Undo2 size={11} />}
            aria-label={`Restore selected ${label}`}
            onClick={() => onRestore(restorable)}
          >
            Restore
          </Button>
        )}
        {dirty && (
          <>
            <span aria-hidden="true" className="bg-accent inline-block h-1.5 w-1.5 rounded-full" />
            <Button
              variant="icon"
              size="sm"
              aria-label={`Revert ${label}`}
              title="Take these edits back"
              onClick={onRevert}
            >
              <RotateCcw size={11} />
            </Button>
          </>
        )}
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
