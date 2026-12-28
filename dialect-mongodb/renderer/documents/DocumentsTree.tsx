import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { VirtualTree } from '@host/renderer/ui';
import { documentNodes, type DocumentNode } from '@ext/dialect-mongodb/shared/documentRows';
import { objectEntry } from '@ext/dialect-mongodb/shared/mongoValue';
import { isChangedAt, type DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import { useOpenNodes } from './openNodes';
import { MarkBadge } from './StagedMark';
import { StubRow, type StubLoading, type UnloadedDocument } from './StubRow';
import { treeKey } from './treeNavigation';
import type { DocumentEditing, OpenValue } from './useDocumentEditing';
import { ValueInput } from './ValueInput';
import { valueColour } from './valueColour';

const INDENT_PX = 16;
const MAX_ID_TEXT = 60;

type TreeNode =
  | ({ readonly kind: 'node'; readonly id: string; readonly of: DocumentRow } & DocumentNode)
  | {
      readonly kind: 'stub';
      readonly id: string;
      readonly of: DocumentRow;
      readonly document: UnloadedDocument;
    };

export interface DocumentsTreeProps {
  readonly editing: DocumentEditing;
  readonly rows: readonly DocumentRow[];
  readonly label: string;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
}

export function DocumentsTree({
  editing,
  rows: documents,
  label,
  isVisible,
  stubLoading
}: DocumentsTreeProps) {
  const treeId = useId();
  const { isOpenTo, toggle } = useOpenNodes();
  const [selectedId, setSelectedId] = useState<string>();
  const [edited, setEdited] = useState<{ readonly id: string; readonly value: OpenValue }>();
  const treeRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () =>
      documents.flatMap((of): TreeNode[] => {
        const { id, at = 0, document } = of;
        if (document.kind !== 'document') return [{ kind: 'stub', id, of, document }];
        const key = objectEntry(document.value, '_id');
        const name = key ? previewText(key, MAX_ID_TEXT) : `Document ${at + 1}`;
        // Documents start open and what is nested in them closed, so a page can be looked over.
        const nodes = documentNodes(document.value, name, id, isOpenTo(0));
        return nodes.map(node => ({ kind: 'node', of, ...node }));
      }),
    [documents, isOpenTo]
  );
  const selectedAt = rows.findIndex(row => row.id === selectedId);

  const startEditing = (row: TreeNode) => {
    // The document itself is edited as text, in the drawer.
    if (row.kind !== 'node' || row.path.length === 0) return;
    const value = editing.openValue(row.of, row.path);
    if (value) setEdited({ id: row.id, value });
  };
  const stopEditing = () => {
    setEdited(undefined);
    treeRef.current?.focus({ preventScroll: true });
  };

  /** Enter opens and closes an object or array, so F2 edits those. */
  const pressEditKey = (key: string, row: TreeNode): boolean => {
    const path = row.kind === 'node' ? row.path : [];
    const isLeaf = row.kind === 'node' && row.toggle === undefined;
    if (key === 'F2' || (key === 'Enter' && isLeaf)) startEditing(row);
    else if (key !== 'Delete') return false;
    else if (path.length === 0) editing.deleteDocuments([row.of]);
    else editing.removeField(row.of, path);
    return true;
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    // A stub's Load button inside the tree keeps its own keys.
    if (event.target instanceof Element && event.target.closest('button')) return;
    if (selectedAt !== -1 && pressEditKey(event.key, rows[selectedAt])) {
      event.preventDefault();
      return;
    }
    const result = treeKey(event.key, rows, selectedId);
    if (!result) return;
    event.preventDefault();
    if (result.kind === 'select') setSelectedId(result.id);
    else toggle(result.id);
  };

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label={label}
      aria-activedescendant={selectedAt === -1 ? undefined : `${treeId}-${selectedId}`}
      tabIndex={0}
      data-testid="mongo-documents-tree"
      className="h-full min-h-0"
      onKeyDown={handleKeyDown}
    >
      <VirtualTree
        rows={rows}
        getRowId={row => row.id}
        renderRow={row => {
          const isSelected = row.id === selectedId;
          const rowProps = {
            id: `${treeId}-${row.id}`,
            role: 'treeitem',
            'aria-selected': isSelected,
            className: isSelected ? 'bg-bg-active' : 'hover:bg-bg-hover',
            onClick: () => setSelectedId(row.id),
            onContextMenu: (event: MouseEvent) => {
              event.preventDefault();
              setSelectedId(row.id);
              const path = row.kind === 'node' ? row.path : undefined;
              editing.showMenu({ x: event.clientX, y: event.clientY, rows: [row.of], path });
            }
          };
          if (row.kind === 'stub') {
            return (
              <div {...rowProps} aria-level={1}>
                <StubRow
                  row={row.of}
                  document={row.document}
                  loading={stubLoading}
                  editing={editing}
                />
              </div>
            );
          }
          return (
            <div
              {...rowProps}
              aria-level={row.depth + 1}
              aria-expanded={row.toggle && row.toggle === 'open'}
              onDoubleClick={() => (row.depth === 0 ? toggle(row.id) : startEditing(row))}
            >
              <NodeRow node={row} row={row.of} onToggle={toggle}>
                {edited?.id === row.id && (
                  <ValueInput
                    value={edited.value}
                    label={row.name}
                    onCommit={text => editing.commitValue(row.of, row.path, text)}
                    onClose={stopEditing}
                  />
                )}
              </NodeRow>
            </div>
          );
        }}
        estimateRowSize={() => 24}
        isVisible={isVisible}
        scrollToIndex={selectedAt}
        className="h-full overflow-y-auto"
      />
    </div>
  );
}

function NodeRow({
  node,
  row,
  onToggle,
  children
}: {
  readonly node: DocumentNode;
  readonly row: DocumentRow;
  readonly onToggle: (id: string) => void;
  /** Takes the place of the value while it is edited. */
  readonly children: ReactNode;
}) {
  const { staged, mark } = row;
  const isDocument = node.depth === 0;
  const isChanged = !isDocument && isChangedAt(row, node.path);
  const Chevron = node.toggle === 'open' ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid="mongo-tree-node"
      className={`flex h-6 cursor-default items-center gap-2 pr-2 font-mono text-xs ${isChanged ? 'bg-warning-subtle' : ''}`}
      style={{ paddingLeft: node.depth * INDENT_PX + 4 }}
    >
      {/* Decorative: the row says whether it is open, and the arrow keys and Enter do the same. */}
      <span
        className="text-text-muted flex w-4 shrink-0 justify-center"
        aria-hidden="true"
        data-testid="mongo-tree-toggle"
        onClick={() => node.toggle && onToggle(node.id)}
      >
        {node.toggle && <Chevron size={12} />}
      </span>
      <span
        className={`text-text-primary max-w-1/2 shrink-0 truncate ${isDocument ? 'font-semibold' : ''} ${mark === 'deleted' ? 'line-through' : ''}`}
      >
        {node.name}
      </span>
      {isDocument && staged && <MarkBadge staged={staged} />}
      {children || (
        <span
          className={`min-w-0 flex-1 truncate ${valueColour(node.valueKind)}`}
          title={node.text}
        >
          {node.text}
        </span>
      )}
      <span className="text-text-muted shrink-0">{node.type}</span>
    </div>
  );
}
