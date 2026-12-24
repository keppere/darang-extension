import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { VirtualTree } from '@host/renderer/ui';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { documentNodes, type DocumentNode } from '@ext/dialect-mongodb/shared/documentRows';
import { objectEntry } from '@ext/dialect-mongodb/shared/mongoValue';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import { useOpenNodes } from './openNodes';
import { StubRow, type StubLoading, type UnloadedDocument } from './StubRow';
import { treeKey } from './treeNavigation';
import { valueColour } from './valueColour';

const INDENT_PX = 16;
const MAX_ID_TEXT = 60;

interface StubNode {
  readonly id: string;
  readonly at: number;
  readonly document: UnloadedDocument;
}

type Row = DocumentNode | StubNode;

export interface DocumentsTreeProps {
  readonly documents: readonly ShownDocument[];
  /** How many documents come before this page. */
  readonly offset: number;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
}

export function DocumentsTree({ documents, offset, isVisible, stubLoading }: DocumentsTreeProps) {
  const treeId = useId();
  const { isOpenTo, toggle } = useOpenNodes();
  const [selectedId, setSelectedId] = useState<string>();
  const rows = useMemo(
    () =>
      documents.flatMap((document, at): Row[] => {
        const id = String(at);
        if (document.kind !== 'document') return [{ id, at, document }];
        const key = objectEntry(document.value, '_id');
        const name = key ? previewText(key, MAX_ID_TEXT) : `Document ${offset + at + 1}`;
        // Documents start open and what is nested in them closed, so a page can be looked over.
        return documentNodes(document.value, name, id, isOpenTo(0));
      }),
    [documents, offset, isOpenTo]
  );
  const selectedAt = rows.findIndex(row => row.id === selectedId);

  const handleKeyDown = (event: KeyboardEvent) => {
    // A stub's Load button inside the tree keeps its own keys.
    if (event.target instanceof Element && event.target.closest('button')) return;
    const result = treeKey(event.key, rows, selectedId);
    if (!result) return;
    event.preventDefault();
    if (result.kind === 'select') setSelectedId(result.id);
    else toggle(result.id);
  };

  return (
    <div
      role="tree"
      aria-label="Documents"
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
            onClick: () => setSelectedId(row.id)
          };
          if ('document' in row) {
            return (
              <div {...rowProps} aria-level={1}>
                <StubRow document={row.document} at={row.at} loading={stubLoading} />
              </div>
            );
          }
          return (
            <div
              {...rowProps}
              aria-level={row.depth + 1}
              aria-expanded={row.toggle && row.toggle === 'open'}
              onDoubleClick={() => row.toggle && toggle(row.id)}
            >
              <NodeRow node={row} onToggle={toggle} />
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
  onToggle
}: {
  readonly node: DocumentNode;
  readonly onToggle: (id: string) => void;
}) {
  const Chevron = node.toggle === 'open' ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid="mongo-tree-node"
      className="flex h-6 cursor-default items-center gap-2 pr-2 font-mono text-xs"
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
        className={`text-text-primary max-w-1/2 shrink-0 truncate ${node.depth === 0 ? 'font-semibold' : ''}`}
      >
        {node.name}
      </span>
      <span className={`min-w-0 flex-1 truncate ${valueColour(node.valueKind)}`} title={node.text}>
        {node.text}
      </span>
      <span className="text-text-muted shrink-0">{node.type}</span>
    </div>
  );
}
