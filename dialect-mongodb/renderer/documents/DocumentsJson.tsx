import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, VirtualTree } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import {
  documentLines,
  documentText,
  type DocumentLine,
  type DocumentTextFormat
} from '@ext/dialect-mongodb/shared/documentRows';
import type { MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { openDepths, useOpenNodes } from './openNodes';
import { StubRow, type StubLoading, type UnloadedDocument } from './StubRow';
import { valueColour } from './valueColour';

const COPIED_MS = 1_500;
const INDENT_PX = 16;

type JsonRow =
  /** `document` is set on its first line, which carries its Copy button. */
  | { readonly kind: 'line'; readonly line: DocumentLine; readonly document?: MongoObject }
  | { readonly kind: 'stub'; readonly at: number; readonly document: UnloadedDocument };

export interface DocumentsJsonProps {
  readonly documents: readonly ShownDocument[];
  readonly format: DocumentTextFormat;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
}

export function DocumentsJson({ documents, format, isVisible, stubLoading }: DocumentsJsonProps) {
  const { isOpenTo, toggle } = useOpenNodes();
  const rows = useMemo(() => {
    const depths = openDepths(documents);
    return documents.flatMap((document, at): JsonRow[] => {
      if (document.kind !== 'document') return [{ kind: 'stub', at, document }];
      const lines = documentLines(document.value, format, String(at), isOpenTo(depths[at]));
      return lines.map((line, position) => ({
        kind: 'line',
        line,
        document: position === 0 ? document.value : undefined
      }));
    });
  }, [documents, format, isOpenTo]);

  return (
    <div className="h-full min-h-0" data-testid="mongo-documents-json">
      <VirtualTree
        rows={rows}
        getRowId={row => (row.kind === 'line' ? row.line.id : `stub-${row.at}`)}
        renderRow={row =>
          row.kind === 'stub' ? (
            <div className="border-border-subtle border-t">
              <StubRow document={row.document} at={row.at} loading={stubLoading} />
            </div>
          ) : (
            <LineRow line={row.line} document={row.document} format={format} onToggle={toggle} />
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
  onToggle
}: {
  readonly line: DocumentLine;
  readonly document?: MongoObject;
  readonly format: DocumentTextFormat;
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
      {document && <CopyDocument document={document} format={format} />}
    </div>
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
