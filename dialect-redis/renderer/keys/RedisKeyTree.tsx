// ──────────────────────────────────────────────
// The key browser's tree. It is one tab stop: the focus stays on the tree and `aria-activedescendant` names the row the
// keyboard is on, so scrolling that row out of the rendered window does not lose the focus.
// ──────────────────────────────────────────────

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Hash,
  KeyRound,
  Layers,
  List,
  ListOrdered,
  Radio,
  Type
} from 'lucide-react';
import { Badge, Button, VirtualTree } from '@host/renderer/ui';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { KeyTreeRow } from '@ext/dialect-redis/shared/redisKeyTree';
import { keyTreeAction } from './redisKeyTreeNav';

const CURRENT_ROW = 'group-focus/keytree:ring-1 group-focus/keytree:ring-inset ring-accent';

function keyTypeIcon(typeName: string | undefined): ReactNode {
  if (!typeName) return null;
  switch (typeName) {
    case 'string':
      return <Type size={13} className="text-accent shrink-0" aria-hidden="true" />;
    case 'hash':
      return <Hash size={13} className="text-status-info shrink-0" aria-hidden="true" />;
    case 'list':
      return <List size={13} className="text-status-success shrink-0" aria-hidden="true" />;
    case 'set':
      return <Layers size={13} className="text-status-warning shrink-0" aria-hidden="true" />;
    case 'zset':
      return <ListOrdered size={13} className="text-status-warning shrink-0" aria-hidden="true" />;
    case 'stream':
      return <Radio size={13} className="text-ai shrink-0" aria-hidden="true" />;
    case 'ReJSON-RL':
      return <Braces size={13} className="text-accent shrink-0" aria-hidden="true" />;
    default:
      return <KeyRound size={13} className="text-text-muted shrink-0" aria-hidden="true" />;
  }
}

interface KeyTreeRowViewProps {
  readonly row: KeyTreeRow;
  readonly keyTypes: Readonly<Record<string, string>>;
  readonly selectedKeyBytes: string | null;
  readonly onToggleFolder: (path: string) => void;
  readonly onSelectKey: (key: RedisBytes) => void;
  readonly onKeyVisible: (key: RedisBytes) => void;
  readonly domId: string;
  /** The row the keyboard is on. */
  readonly isCurrent: boolean;
  readonly onPointAt: () => void;
}

function KeyTreeRowView({
  row,
  keyTypes,
  selectedKeyBytes,
  onToggleFolder,
  onSelectKey,
  onKeyVisible,
  domId,
  isCurrent,
  onPointAt
}: KeyTreeRowViewProps) {
  const rowKey = row.kind === 'key' ? row.key : null;
  useEffect(() => {
    if (rowKey) onKeyVisible(rowKey);
  }, [rowKey, onKeyVisible]);

  const treeItem = {
    id: domId,
    role: 'treeitem',
    tabIndex: -1,
    'aria-level': row.depth + 1
  } as const;
  const currentClass = isCurrent ? CURRENT_ROW : '';
  const indentPx = row.depth * 14 + 8;
  if (row.kind === 'folder') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        {...treeItem}
        data-testid="redis-folder-row"
        data-folder-name={row.name}
        aria-expanded={row.isExpanded}
        onClick={() => {
          onPointAt();
          onToggleFolder(row.path);
        }}
        className={`hover:bg-bg-hover text-text-primary h-7 w-full justify-start gap-1.5 rounded-none px-2 font-normal ${currentClass}`}
        style={{ paddingLeft: `${indentPx}px` }}
      >
        {row.isExpanded ? (
          <ChevronDown size={13} className="text-text-muted shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight size={13} className="text-text-muted shrink-0" aria-hidden="true" />
        )}
        {row.isExpanded ? (
          <FolderOpen size={13} className="text-text-secondary shrink-0" aria-hidden="true" />
        ) : (
          <Folder size={13} className="text-text-secondary shrink-0" aria-hidden="true" />
        )}
        <span
          className={`min-w-0 flex-1 truncate text-left font-mono text-xs ${
            row.isEmptySegment ? 'text-text-muted italic' : ''
          }`}
        >
          {row.name}
        </span>
        <span className="text-text-muted shrink-0 font-mono text-[11px]">
          {row.keyCount.toLocaleString()}
        </span>
      </Button>
    );
  }

  const isSelected = selectedKeyBytes === row.key.bytes;
  const typeName = keyTypes[row.key.bytes];
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      {...treeItem}
      data-testid="redis-key-row"
      data-key-display={row.key.display}
      data-key-type={typeName ?? ''}
      aria-selected={isSelected}
      onClick={() => {
        onPointAt();
        onSelectKey(row.key);
      }}
      className={`h-7 w-full justify-start gap-1.5 rounded-none px-2 font-normal ${
        // Important, or the button's own transparent background wins.
        isSelected ? 'bg-accent-subtle! text-text-primary' : 'hover:bg-bg-hover text-text-primary'
      } ${currentClass}`}
      style={{ paddingLeft: `${indentPx + 14}px` }}
    >
      <span className="flex w-3.5 shrink-0 items-center justify-center">
        {keyTypeIcon(typeName)}
      </span>
      <span className="min-w-0 flex-1 truncate text-left font-mono text-xs" title={row.key.display}>
        {row.name}
      </span>
      {!row.key.isUtf8 && (
        <Badge variant="warning" data-testid="redis-key-binary-badge" className="shrink-0">
          binary
        </Badge>
      )}
    </Button>
  );
}

export interface RedisKeyTreeProps {
  readonly rows: KeyTreeRow[];
  readonly keyTypes: Readonly<Record<string, string>>;
  readonly selectedKeyBytes: string | null;
  readonly isVisible: boolean;
  readonly emptyText: string;
  readonly onToggleFolder: (path: string) => void;
  readonly onSelectKey: (key: RedisBytes) => void;
  readonly onKeyVisible: (key: RedisBytes) => void;
}

export function RedisKeyTree({
  rows,
  keyTypes,
  selectedKeyBytes,
  isVisible,
  emptyText,
  onToggleFolder,
  onSelectKey,
  onKeyVisible
}: RedisKeyTreeProps) {
  const treeId = useId();
  const treeRef = useRef<HTMLDivElement>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  // Only the keyboard scrolls the tree: rows that arrive during a scan must not pull it back to the current one.
  const [followsKeyboard, setFollowsKeyboard] = useState(false);
  const currentIndex = useMemo(() => {
    const byId = rows.findIndex(row => row.id === currentId);
    if (byId >= 0) return byId;
    const selected = rows.findIndex(
      row => row.kind === 'key' && row.key.bytes === selectedKeyBytes
    );
    return Math.max(selected, 0);
  }, [rows, currentId, selectedKeyBytes]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = keyTreeAction(rows, currentIndex, event.key);
    if (!action) return;
    event.preventDefault();
    setCurrentId(rows[action.kind === 'move' ? action.index : currentIndex].id);
    setFollowsKeyboard(true);
    if (action.kind === 'toggle') onToggleFolder(action.path);
    else if (action.kind === 'select') onSelectKey(action.key);
  };

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label="Redis keys"
      aria-activedescendant={rows.length > 0 ? `${treeId}-${currentIndex}` : undefined}
      tabIndex={0}
      data-testid="redis-key-tree"
      className="group/keytree flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={handleKeyDown}
      onWheel={() => setFollowsKeyboard(false)}
      onPointerDown={() => setFollowsKeyboard(false)}
    >
      <VirtualTree
        rows={rows}
        getRowId={row => row.id}
        renderRow={(row, index) => (
          <KeyTreeRowView
            row={row}
            keyTypes={keyTypes}
            selectedKeyBytes={selectedKeyBytes}
            onToggleFolder={onToggleFolder}
            onSelectKey={onSelectKey}
            onKeyVisible={onKeyVisible}
            domId={`${treeId}-${index}`}
            isCurrent={index === currentIndex}
            onPointAt={() => {
              setCurrentId(row.id);
              // Not on the row, which can scroll out of the rendered window.
              treeRef.current?.focus({ preventScroll: true });
            }}
          />
        )}
        estimateRowSize={() => 28}
        isVisible={isVisible}
        scrollToIndex={followsKeyboard ? currentIndex : undefined}
        className="min-h-0 flex-1 overflow-y-auto"
        emptyState={
          <div className="text-text-muted px-3 py-6 text-center text-xs">{emptyText}</div>
        }
      />
    </div>
  );
}
