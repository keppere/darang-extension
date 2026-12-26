import { methodLabelOf } from '@ext/http/shared/socketRequest';
import type { DragEvent, MouseEvent } from 'react';
import { ChevronDown, ChevronRight, CircleHelp, Folder, FolderOpen, PanelLeft } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { CollectionTreeRow } from '@ext/http/shared/collectionTree';
import { CollectionIcon } from '../icons';
import { MethodLabel } from './MethodLabel';
import { OwnEnvironmentMark } from './OwnEnvironmentMark';

const INDENT_PX = 14;

/** Where a dragged item would land: a line at an edge of the row, or the whole row for a folder. */
export type DropMark = 'before' | 'inside' | 'after';

const DROP_MARKS: Record<DropMark, string> = {
  before: 'border-t-accent',
  inside: 'bg-accent-subtle',
  after: 'border-b-accent'
};

interface SidebarToggleProps {
  name: string;
  isShown: boolean;
  onToggle: (isShown: boolean) => void;
}

/** Seen while it is on, and otherwise with the pointer or the focus on its row. */
function SidebarToggle({ name, isShown, onToggle }: SidebarToggleProps) {
  return (
    <Button
      variant="icon"
      size="sm"
      className={
        isShown
          ? 'text-accent'
          : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100'
      }
      title={isShown ? 'Hide from sidebar' : 'Show in sidebar'}
      aria-label={`Show ${name} in the sidebar`}
      aria-pressed={isShown}
      onClick={event => {
        event.stopPropagation();
        onToggle(!isShown);
      }}
      onDoubleClick={event => event.stopPropagation()}
    >
      <PanelLeft size={13} />
    </Button>
  );
}

export interface CollectionRootRowProps {
  id: string;
  name: string;
  isSelected: boolean;
  isInSidebar: boolean;
  onSelect: () => void;
  onToggleInSidebar: (isShown: boolean) => void;
}

/** The collection itself, above everything in it. */
export function CollectionRootRow({
  id,
  name,
  isSelected,
  isInSidebar,
  onSelect,
  onToggleInSidebar
}: CollectionRootRowProps) {
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={1}
      aria-selected={isSelected}
      data-testid="http-tree-root"
      onClick={onSelect}
      className={`group text-text-primary mt-1 flex h-7 shrink-0 cursor-pointer items-center gap-1.5 px-2 text-xs font-semibold select-none ${
        isSelected ? 'bg-accent-subtle' : 'hover:bg-bg-hover'
      }`}
    >
      <CollectionIcon size={14} />
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      <SidebarToggle name={name} isShown={isInSidebar} onToggle={onToggleInSidebar} />
    </div>
  );
}

export interface CollectionTreeRowViewProps {
  id: string;
  row: CollectionTreeRow;
  isSelected: boolean;
  isInSidebar: boolean;
  dropMark?: DropMark;
  onSelect: () => void;
  /** On a double click. */
  onOpen: () => void;
  onToggleInSidebar: (isShown: boolean) => void;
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
  isInSidebar,
  dropMark,
  onSelect,
  onOpen,
  onToggleInSidebar,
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
      aria-level={depth + 2}
      aria-selected={isSelected}
      aria-expanded={hasChildren ? isExpanded : undefined}
      data-testid="http-tree-row"
      data-item-name={item.name}
      draggable
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`group text-text-primary flex h-7 cursor-pointer items-center gap-1.5 border-y border-transparent pr-2 text-xs select-none ${
        isSelected ? 'bg-accent-subtle' : 'hover:bg-bg-hover'
      } ${dropMark ? DROP_MARKS[dropMark] : ''}`}
      style={{ paddingLeft: `${(depth + 1) * INDENT_PX + 8}px` }}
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
      <OwnEnvironmentMark item={item} />
      {item.kind === 'folder' && (
        <SidebarToggle name={item.name} isShown={isInSidebar} onToggle={onToggleInSidebar} />
      )}
    </div>
  );
}
