import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, VirtualTree } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import {
  documentLines,
  documentText,
  type DocumentLine,
  type DocumentTextFormat
} from '@ext/dialect-mongodb/shared/documentRows';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { openDepths, useOpenNodes } from './openNodes';
import { MarkBadge } from './StagedMark';
import { StubRow, type StubLoading, type UnloadedDocument } from './StubRow';
import type { DocumentEditing } from './useDocumentEditing';
import { valueColour } from './valueColour';

const COPIED_MS = 1_500;
const INDENT_PX = 16;

/** Set on a document's first line, which carries its buttons. */
interface LineDocument {
  readonly row: DocumentRow;
  readonly value: MongoObject;
}

type JsonRow =
  | { readonly kind: 'line'; readonly line: DocumentLine; readonly document?: LineDocument }
  | { readonly kind: 'stub'; readonly of: DocumentRow; readonly document: UnloadedDocument };

export interface DocumentsJsonProps {
  readonly editing: DocumentEditing;
  readonly format: DocumentTextFormat;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
}

export function DocumentsJson({ editing, format, isVisible, stubLoading }: DocumentsJsonProps) {
  const { isOpenTo, toggle } = useOpenNodes();
  const rows = useMemo(() => {
    const depths = openDepths(editing.rows.map(row => row.document));
    return editing.rows.flatMap((row, at): JsonRow[] => {
      const { id, document } = row;
      if (document.kind !== 'document') return [{ kind: 'stub', of: row, document }];
      const lines = documentLines(document.value, format, id, isOpenTo(depths[at]));
      return lines.map((line, position) => ({
        kind: 'line',
        line,
        document: position === 0 ? { row, value: document.value } : undefined
      }));
    });
  }, [editing.rows, format, isOpenTo]);

  return (
    <div className="h-full min-h-0" data-testid="mongo-documents-json">
      <VirtualTree
        rows={rows}
        getRowId={row => (row.kind === 'line' ? row.line.id : `stub-${row.of.id}`)}
        renderRow={row =>
          row.kind === 'stub' ? (
            <div className="border-border-subtle border-t">
              <StubRow
                row={row.of}
                document={row.document}
                loading={stubLoading}
                editing={editing}
              />
            </div>
          ) : (
            <LineRow
              line={row.line}
              document={row.document}
              format={format}
              editing={editing}
              onToggle={toggle}
            />
          )
        }
        estimateRowSize={() => 20}
        isVisible={isVisible}
        className="h-full overflow-y-auto"
      />
    </div>
  );
}

function LineRow({
  line,
  document,
  format,
  editing,
  onToggle
}: {
  readonly line: DocumentLine;
  readonly document?: LineDocument;
  readonly format: DocumentTextFormat;
  readonly editing: DocumentEditing;
  readonly onToggle: (id: string) => void;
}) {
  const isOpen = line.toggle === 'open';
  return (
    <div
      data-testid="mongo-json-line"
      className={`flex items-start pr-2 font-mono text-xs leading-5 ${document ? 'border-border-subtle border-t pt-1' : ''}`}
      style={{ paddingLeft: line.depth * INDENT_PX + 4 }}
    >
      <span className="w-5 shrink-0">
        {line.toggle && (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 w-5 p-0"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${line.key?.slice(0, -1) ?? 'item'}`}
            onClick={() => onToggle(line.id)}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </Button>
        )}
      </span>
      <span className="min-w-0 flex-1 break-words whitespace-pre-wrap select-text">
        {line.key !== undefined && <span className="text-text-primary">{line.key} </span>}
        <span className={valueColour(line.valueKind)}>{line.text}</span>
        {line.note && <span className="text-text-muted ml-2 italic">{line.note}</span>}
      </span>
      {document && (
        <span className="flex shrink-0 items-center gap-1">
          <DocumentButtons row={document.row} editing={editing} />
          <CopyDocument document={document.value} format={format} />
        </span>
      )}
    </div>
  );
}

function DocumentButtons({
  row,
  editing
}: {
  readonly row: DocumentRow;
  readonly editing: DocumentEditing;
}) {
  const { staged, mark } = row;
  const change = [
    { name: 'edit', label: 'Edit', onClick: () => editing.editDocument(row) },
    { name: 'duplicate', label: 'Duplicate', onClick: () => editing.duplicateDocument(row) },
    { name: 'delete', label: 'Delete', onClick: () => editing.deleteDocuments([row]) }
  ];
  const discard = staged
    ? [
        {
          name: 'discard',
          label: 'Discard Changes',
          onClick: () => editing.stage({ type: 'discard', id: staged.id })
        }
      ]
    : [];
  return (
    <>
      {staged && <MarkBadge staged={staged} />}
      {[...(mark === 'deleted' ? [] : change), ...discard].map(({ name, label, onClick }) => (
        <Button
          key={name}
          variant="ghost"
          size="sm"
          className="h-5"
          data-testid={`mongo-document-${name}`}
          onClick={onClick}
        >
          {label}
        </Button>
      ))}
    </>
  );
}

function CopyDocument({
  document,
  format
}: {
  readonly document: MongoObject;
  readonly format: DocumentTextFormat;
}) {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setIsCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);

  const copy = async () => {
    const { success, error } = await writeHostClipboardText(documentText(document, format));
    if (success) setIsCopied(true);
    else await hostDialogs.alert({ title: 'Not copied', message: error ?? 'Unknown error' });
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-5 shrink-0"
      data-testid="mongo-document-copy"
      onClick={() => void copy()}
    >
      {isCopied ? <Check size={12} /> : <Copy size={12} />}
      {isCopied ? 'Copied' : 'Copy'}
    </Button>
  );
}
