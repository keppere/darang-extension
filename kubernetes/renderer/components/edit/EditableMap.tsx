import { useMemo } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { REMOVE } from '@ext/kubernetes/renderer/editing';
import {
  MAP_KEY,
  MAP_VALUE,
  mapAdd,
  mapEdit,
  mapModel,
  mapRemove,
  mapRestore,
  pairsOf,
  pairsValue,
  type ModelRow,
  type Pairs
} from '@ext/kubernetes/renderer/editing/gridModel';
import type { EditPath } from '@ext/kubernetes/renderer/overview/types';
import type { KubeGridColumn } from '../KubeGrid';
import { EditableGrid, type EditableColumn } from './EditableGrid';
import { useOverviewEdit } from './editContext';

const COLUMNS: KubeGridColumn[] = [{ name: MAP_KEY }, { name: MAP_VALUE }];
const EDITABLE: Record<string, EditableColumn | undefined> = {
  [MAP_KEY]: { control: { type: 'string' } },
  [MAP_VALUE]: { control: { type: 'string', multiline: true } }
};

/**
 * A block of key/value pairs (labels, annotations, a node selector, a ConfigMap's data, a quota) that can be changed as a whole, as a
 * two-column `KubeGrid` in CRUD mode: a double click edits a key or a value, Add makes a pair, Delete removes the selected ones. Every
 * change writes the new whole map into the page's draft (an emptied map removes the field). Without an edit controller, or while editing
 * is off, it is the plain pairs.
 */
export function EditableMap({
  path,
  label,
  clusterId,
  namespace,
  fallbackEntries
}: {
  path: EditPath;
  /** The block's name (`Labels`), used in the accessible names. */
  label: string;
  clusterId: string;
  namespace?: string;
  /** What the block shows when the page has no map at `path` (the display the spec already built). */
  fallbackEntries?: Array<[string, string]>;
}) {
  const controller = useOverviewEdit();
  const current = controller ? controller.valueAt(path) : undefined;
  const liveRaw = controller ? controller.liveAt(path) : undefined;
  const live = useMemo<Pairs>(
    () => (liveRaw === undefined ? (fallbackEntries ?? []) : pairsOf(liveRaw)),
    [liveRaw, fallbackEntries]
  );
  const draft = useMemo<Pairs>(
    () => (current === REMOVE ? [] : current === undefined ? live : pairsOf(current)),
    [current, live]
  );
  const model = useMemo(() => mapModel(live, draft), [live, draft]);

  if (!controller || !controller.enabled) {
    const plain = (
      <dl className="m-0 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1 text-xs">
        {draft.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted break-all">{k}</dt>
            <dd className="m-0 break-all">{v}</dd>
          </div>
        ))}
      </dl>
    );
    return controller?.disabledReason ? (
      <div title={controller.disabledReason}>{plain}</div>
    ) : (
      plain
    );
  }

  const write = (next: Pairs) =>
    controller.set({ path, control: { type: 'map' } }, pairsValue(next));

  return (
    <EditableGrid
      label={label}
      columns={COLUMNS}
      rows={model.rows}
      editable={EDITABLE}
      clusterId={clusterId}
      namespace={namespace}
      dirty={controller.isDirty(path)}
      emptyText={`No ${label.toLowerCase()}`}
      onEdit={(row: ModelRow, column, value) => {
        const key = row.cells[MAP_KEY];
        const text = typeof value === 'symbol' ? '' : String(value);
        const made = mapEdit(draft, key, column === MAP_KEY ? MAP_KEY : MAP_VALUE, text);
        if ('error' in made) void hostDialogs.alert(`${label}: ${made.error}`);
        else write(made.pairs);
      }}
      onAdd={() => write(mapAdd(draft))}
      onRemove={rows =>
        write(
          mapRemove(
            draft,
            rows.map(r => r.cells[MAP_KEY])
          )
        )
      }
      onRestore={rows =>
        write(
          mapRestore(
            draft,
            live,
            rows.map(r => r.cells[MAP_KEY])
          )
        )
      }
      onRevert={() => controller.revert(path)}
    />
  );
}
