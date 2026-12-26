import { useEffect, useId, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ContextMenu, VirtualTree, type MenuItem } from '@host/renderer/ui';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  canMoveTo,
  findItem,
  isRenamable,
  type MoveTarget
} from '@ext/http/shared/collectionEdits';
import {
  collectionTreeRows,
  dropTargetOf,
  WHOLE_COLLECTION,
  type CollectionTreeRow
} from '@ext/http/shared/collectionTree';
import { askToDelete, askToRename, move, shift } from './collectionActions';
import { collectionMenu } from './collectionMenu';
import { openRequestTab } from './collectionTabs';
import { closeInSidebar, isAllInSidebar, showInSidebar } from '../sidebar/sidebarTree';
import {
  EMPTY_SIDEBAR_VIEW,
  selectItem,
  setExpanded,
  useCollectionView
} from './collectionViews.store';
import { CollectionRootRow, CollectionTreeRowView, type DropMark } from './CollectionTreeRowView';
import { isMenuKey, treeCommand } from './treeKeys';

const DRAG_TYPE = 'application/x-darang-http-item';
const ROW_PX = 28;

interface Drop {
  rowId: string;
  target: MoveTarget;
  mark: DropMark;
}

export interface CollectionTreeProps {
  collectionId: string;
  collectionName: string;
  collection: HttpCollection;
  search: string;
  isVisible: boolean;
}

function dropOn(
  collection: HttpCollection,
  row: CollectionTreeRow,
  draggedId: string,
  event: DragEvent
): Drop | undefined {
  const box = event.currentTarget.getBoundingClientRect();
  const target = dropTargetOf(collection, row, (event.clientY - box.top) / (box.height || 1));
  if (!canMoveTo(collection, draggedId, target)) return undefined;
  const isInside = target.parentId === row.item.id;
  const mark = isInside ? 'inside' : target.beforeId === row.item.id ? 'before' : 'after';
  return { rowId: row.item.id, target, mark };
}

/** A collection with its folders and requests, walked with the arrows, moved with Alt and the arrows or by dragging. */
export function CollectionTree({
  collectionId,
  collectionName,
  collection,
  search,
  isVisible
}: CollectionTreeProps) {
  const treeId = useId();
  const {
    selectedId,
    collapsedIds,
    sidebar = EMPTY_SIDEBAR_VIEW
  } = useCollectionView(collectionId);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  const [draggedId, setDraggedId] = useState<string>();
  const [drop, setDrop] = useState<Drop>();
  const rows = useMemo(
    () => collectionTreeRows(collection, new Set(collapsedIds), search),
    [collection, collapsedIds, search]
  );
  const selectedIndex = rows.findIndex(({ item }) => item.id === selectedId);
  // An item that is gone leaves the collection selected, as the details beside the tree say.
  const isRootSelected = selectedId === undefined || !findItem(collection, selectedId);
  const rowDomId = (itemId = WHOLE_COLLECTION) => `${treeId}-${itemId}`;

  const select = (row?: CollectionTreeRow) => selectItem(collectionId, row?.item.id);
  // A search opens every folder it found something in.
  const toggle = ({ item, isExpanded }: CollectionTreeRow) => {
    if (search.trim() === '') setExpanded(collectionId, [item.id], !isExpanded);
  };
  const toggleInSidebar = (itemId: string, isShown: boolean) =>
    (isShown ? showInSidebar : closeInSidebar)(collectionId, itemId);
  const endDrag = () => {
    setDraggedId(undefined);
    setDrop(undefined);
  };

  // A row scrolled out of sight during its drag is no longer there to say that the drag ended. The pointer does not move
  // for the page while something is dragged, so when it does, the drag is over.
  useEffect(() => {
    if (draggedId === undefined) return;
    const end = () => {
      setDraggedId(undefined);
      setDrop(undefined);
    };
    window.addEventListener('pointermove', end);
    return () => window.removeEventListener('pointermove', end);
  }, [draggedId]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (isRootSelected && isMenuKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      const box = document.getElementById(rowDomId())?.getBoundingClientRect();
      setMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0, items: collectionMenu(collectionId) });
      return;
    }
    const command = treeCommand(rows, selectedId, event);
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    if (command.kind === 'select') return select(command.row);
    const { row } = command;
    switch (command.kind) {
      case 'expand':
      case 'collapse':
        return toggle(row);
      case 'open':
        return row.item.kind === 'request'
          ? openRequestTab(collectionId, row.item.id)
          : toggle(row);
      case 'rename':
        if (isRenamable(row.item)) void askToRename(collectionId, row.item);
        return;
      case 'delete':
        return void askToDelete(collectionId, row.item);
      case 'menu': {
        const box = document.getElementById(rowDomId(row.item.id))?.getBoundingClientRect();
        const items = collectionMenu(collectionId, row.item);
        return setMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0, items });
      }
      case 'shift':
        return shift(collectionId, row.item.id, command.direction);
      default:
        return command satisfies never;
    }
  };

  return (
    <>
      <div
        role="tree"
        aria-label="Requests"
        aria-activedescendant={
          isRootSelected ? rowDomId() : selectedIndex === -1 ? undefined : rowDomId(selectedId)
        }
        tabIndex={0}
        data-testid="http-tree"
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={handleKeyDown}
        onContextMenu={event => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY, items: collectionMenu(collectionId) });
        }}
        onDragOver={event => {
          // Under the last row is the end of the top level.
          if (draggedId === undefined || event.isDefaultPrevented()) return;
          event.preventDefault();
          setDrop(undefined);
        }}
        onDragLeave={event => {
          const { currentTarget, relatedTarget } = event;
          if (!(relatedTarget instanceof Node && currentTarget.contains(relatedTarget))) {
            setDrop(undefined);
          }
        }}
        onDrop={event => {
          if (draggedId === undefined || event.isDefaultPrevented()) return;
          event.preventDefault();
          move(collectionId, draggedId, {});
          endDrag();
        }}
      >
        <CollectionRootRow
          id={rowDomId()}
          name={collectionName}
          isSelected={isRootSelected}
          isInSidebar={isAllInSidebar(collection, sidebar, WHOLE_COLLECTION)}
          onSelect={() => select()}
          onToggleInSidebar={isShown => toggleInSidebar(WHOLE_COLLECTION, isShown)}
        />
        <VirtualTree
          rows={rows}
          getRowId={({ item }) => item.id}
          estimateRowSize={() => ROW_PX}
          scrollToIndex={selectedIndex === -1 ? undefined : selectedIndex}
          isVisible={isVisible}
          className="min-h-0 flex-1 overflow-y-auto py-1"
          emptyState={
            <div className="text-text-muted px-3 py-6 text-center text-xs">
              {search.trim() === '' ? 'No requests yet.' : 'Nothing matches.'}
            </div>
          }
          renderRow={row => (
            <CollectionTreeRowView
              id={rowDomId(row.item.id)}
              row={row}
              isSelected={row.item.id === selectedId}
              isInSidebar={isAllInSidebar(collection, sidebar, row.item.id)}
              onToggleInSidebar={isShown => toggleInSidebar(row.item.id, isShown)}
              onOpen={() => {
                if (row.item.kind === 'request') openRequestTab(collectionId, row.item.id);
              }}
              dropMark={drop?.rowId === row.item.id ? drop.mark : undefined}
              onSelect={() => {
                select(row);
                if (row.item.kind !== 'request') toggle(row);
              }}
              onContextMenu={event => {
                event.preventDefault();
                event.stopPropagation();
                select(row);
                const items = collectionMenu(collectionId, row.item);
                setMenu({ x: event.clientX, y: event.clientY, items });
              }}
              onDragStart={event => {
                event.dataTransfer.setData(DRAG_TYPE, row.item.id);
                event.dataTransfer.effectAllowed = 'move';
                setDraggedId(row.item.id);
              }}
              onDragOver={event => {
                if (draggedId === undefined) return;
                const next = dropOn(collection, row, draggedId, event);
                // Handled here either way: a row that takes no drop is not the empty space under the tree.
                event.stopPropagation();
                if (next) event.preventDefault();
                if (next?.rowId !== drop?.rowId || next?.mark !== drop?.mark) setDrop(next);
              }}
              onDrop={event => {
                if (draggedId === undefined) return;
                event.preventDefault();
                event.stopPropagation();
                const last = dropOn(collection, row, draggedId, event);
                if (last) move(collectionId, draggedId, last.target);
                endDrag();
              }}
              onDragEnd={endDrag}
            />
          )}
        />
      </div>
      {/* Beside the tree: what is pressed in the menu would reach the tree's own handlers. */}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />
      )}
    </>
  );
}
