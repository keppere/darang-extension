import { methodLabelOf } from '@ext/http/shared/socketRequest';
import type { DragEvent, MouseEvent } from 'react';
import { ChevronDown, ChevronRight, CircleHelp, Folder, FolderOpen } from 'lucide-react';
import type { CollectionTreeRow } from '@ext/http/shared/collectionTree';
import { MethodLabel } from './MethodLabel';

const INDENT_PX = 14;

/** Where a dragged item would land: a line at an edge of the row, or the whole row for a folder. */
export type DropMark = 'before' | 'inside' | 'after';

const DROP_MARKS: Record<DropMark, string> = {
  before: 'border-t-accent',
  inside: 'bg-accent-subtle',
  after: 'border-b-accent'
};

export interface CollectionTreeRowViewProps {
  id: string;
  row: CollectionTreeRow;
  isSelected: boolean;
  dropMark?: DropMark;
  onSelect: () => void;
  onContextMenu: (event: MouseEvent) => void;
  onDragStart: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
  onDragEnd: () => void;
}

export function CollectionTreeRowView({
  id,
  row: { item, depth, hasChildren, isExpanded },
  isSelected,
  dropMark,
  onSelect,
  onContextMenu,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: CollectionTreeRowViewProps) {
  const Chevron = isExpanded ? ChevronDown : ChevronRight;
  const FolderShape = isExpanded ? FolderOpen : Folder;
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={isSelected}
      aria-expanded={hasChildren ? isExpanded : undefined}
      data-testid="http-tree-row"
      data-item-name={item.name}
      draggable
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`text-text-primary flex h-7 cursor-pointer items-center gap-1.5 border-y border-transparent pr-2 text-xs select-none ${
        isSelected ? 'bg-accent-subtle' : 'hover:bg-bg-hover'
      } ${dropMark ? DROP_MARKS[dropMark] : ''}`}
      style={{ paddingLeft: `${depth * INDENT_PX + 8}px` }}
    >
      {item.kind === 'request' ? (
        <span className="w-[13px] shrink-0" />
      ) : (
        <Chevron
          size={13}
          className={`text-text-muted shrink-0 ${hasChildren ? '' : 'invisible'}`}
          aria-hidden="true"
        />
      )}
      {item.kind === 'request' && <MethodLabel method={methodLabelOf(item.request)} />}
      {item.kind === 'folder' && (
        <FolderShape size={13} className="text-text-secondary shrink-0" aria-hidden="true" />
      )}
      {item.kind === 'unsupported' && (
        <CircleHelp size={13} className="text-text-muted shrink-0" aria-hidden="true" />
      )}
      <span
        className={`min-w-0 flex-1 truncate ${item.kind === 'unsupported' ? 'text-text-muted italic' : ''}`}
        title={
          item.kind === 'unsupported'
            ? `${item.name}: saved by a later version of Darang, and kept as it is`
            : item.name
        }
      >
        {item.name}
      </span>
    </div>
  );
}
