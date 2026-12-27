// ──────────────────────────────────────────────
// The entries of a key in the app's own grid: cells edited in place, and rows added and deleted with its marks.
// ──────────────────────────────────────────────

import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { AbcGrid } from '@host/renderer/grid';
import { ContextMenu, type MenuItem } from '@host/renderer/ui';
import { ENTRY_EDITABILITY, entryFields, entryGridRows, entryRowId } from './entryGridRows';
import { ENTRY_KINDS, type RedisEntriesType, type RedisEntry } from './redisEntries';
import {
  withCell,
  withDeleted,
  withNewCell,
  withNewEntry,
  withoutNewEntry,
  type RedisKeyDraft
} from './redisKeyDraft';

const WIDTHS: Readonly<Record<RedisEntriesType, Record<string, number>>> = {
  hash: { Field: 160, Value: 280 },
  list: { Value: 440 },
  set: { Member: 440 },
  zset: { Member: 320, Score: 120 },
  stream: { ID: 160, Entry: 320 }
};

interface OpenMenu {
  readonly x: number;
  readonly y: number;
  readonly items: MenuItem[];
}

interface RedisEntriesGridProps {
  readonly type: RedisEntriesType;
  readonly entries: readonly RedisEntry[];
  readonly draft: RedisKeyDraft;
  readonly isEditable: boolean;
  readonly hasMore: boolean;
  readonly isLoadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly onChange: (draft: RedisKeyDraft) => void;
}

export function RedisEntriesGrid({
  type,
  entries,
  draft,
  isEditable,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onChange
}: RedisEntriesGridProps) {
  const { columns, noun } = ENTRY_KINDS[type];
  const label = noun[0].toUpperCase() + noun.slice(1);
  const fields = useMemo(() => entryFields(type, isEditable), [type, isEditable]);
  const { rows, edits, deletes, inserts } = useMemo(
    () => entryGridRows(type, entries, draft),
    [type, entries, draft]
  );
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  const rowAction = useCallback(
    (index: number, insertId?: string) => {
      if (!isEditable) return null;
      const entry = insertId === undefined ? entries[index] : undefined;
      if (!entry && insertId === undefined) return null;
      const isDeleted = entry !== undefined && draft.changed[entry.id]?.isDeleted === true;
      return {
        label: `${isDeleted ? 'Restore' : 'Delete'} ${label}`,
        icon: isDeleted ? <RotateCcw size={12} /> : <Trash2 size={12} />,
        onClick: () => {
          if (entry) onChange(withDeleted(draft, entry, !isDeleted));
          else if (insertId !== undefined) onChange(withoutNewEntry(draft, insertId));
        }
      };
    },
    [isEditable, entries, draft, label, onChange]
  );
  const listIndex = useCallback((index: number) => Number(entries[index]?.id ?? index), [entries]);

  const changeCell = (index: number, column: string, _old: unknown, typed: unknown) => {
    const entry = entries[index];
    // The grid gives null for an emptied cell; Redis only knows empty text.
    if (entry) onChange(withCell(draft, entry, columns.indexOf(column), String(typed ?? '')));
  };

  const openMenu = (
    index: number,
    _column: string | null,
    selected: number[],
    event: MouseEvent,
    insertId?: string
  ) => {
    event.preventDefault();
    if (!isEditable) return;
    const items: MenuItem[] = [
      { label: `Add ${label}`, onClick: () => onChange(withNewEntry(draft)) }
    ];
    if (insertId !== undefined) {
      items.push({
        label: `Discard Pending ${label}`,
        danger: true,
        onClick: () => onChange(withoutNewEntry(draft, insertId))
      });
    } else {
      const targets = (selected.includes(index) ? selected : [index]).flatMap(
        row => entries[row] ?? []
      );
      const isRestoring = draft.changed[entries[index]?.id]?.isDeleted === true;
      const many = targets.length > 1 ? ` (${targets.length})` : '';
      items.push({
        label: `${isRestoring ? 'Restore' : 'Delete'} ${label}${many}`,
        danger: !isRestoring,
        onClick: () =>
          onChange(targets.reduce((next, entry) => withDeleted(next, entry, !isRestoring), draft))
      });
    }
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  return (
    <div className="relative min-h-0 flex-1" data-testid="redis-entries">
      <AbcGrid
        fields={fields}
        rows={rows}
        rowKey={entryRowId}
        tableKey={`redis-entries:${type}`}
        initialColumnWidths={WIDTHS[type]}
        fillWidth
        hideColumnTypes
        hideFooter
        editabilityContext={ENTRY_EDITABILITY}
        pendingEdits={edits}
        pendingDeletes={deletes}
        pendingInserts={inserts}
        rowNumber={type === 'list' ? listIndex : undefined}
        rowAction={rowAction}
        onCellValueChanged={changeCell}
        onPendingInsertCellChange={(id, column, typed) =>
          onChange(withNewCell(draft, id, columns.indexOf(column), String(typed ?? '')))
        }
        onCellContextMenu={openMenu}
        hasMore={hasMore}
        isLoadingMore={isLoadingMore}
        onLoadMore={onLoadMore}
        addRow={
          isEditable
            ? { label: `Add ${noun}`, onClick: () => onChange(withNewEntry(draft)) }
            : undefined
        }
      />
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
