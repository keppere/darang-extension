import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { DocumentLine } from '@ext/dialect-mongodb/shared/documentRows';
import { valueColour } from './valueColour';

const INDENT_PX = 16;

/** One line of a document drawn as text. */
export function DocumentLineRow({
  line,
  startsDocument,
  onToggle,
  children
}: {
  readonly line: DocumentLine;
  readonly startsDocument: boolean;
  readonly onToggle: (id: string) => void;
  /** Buttons at the end of the line. */
  readonly children?: ReactNode;
}) {
  const isOpen = line.toggle === 'open';
  return (
    <div
      data-testid="mongo-json-line"
      className={`flex items-start pr-2 font-mono text-xs leading-5 ${startsDocument ? 'border-border-subtle border-t pt-1' : ''}`}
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
      {children && <span className="flex shrink-0 items-center gap-1">{children}</span>}
    </div>
  );
}
