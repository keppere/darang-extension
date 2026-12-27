import { useRef } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, SegmentedControl } from '@host/renderer/ui';
import { knownFields } from '@ext/dialect-mongodb/shared/documentPage';
import { objectEntry } from '@ext/dialect-mongodb/shared/mongoValue';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import { previewText } from '@ext/dialect-mongodb/shared/valueText';
import type { DrawerContent } from '../table/WithDrawer';
import { DocumentsTree } from './DocumentsTree';
import { DocumentText } from './DocumentText';
import { rowRefusal } from './editScope';
import { MarkBadge } from './StagedMark';
import { StubRow, type StubLoading } from './StubRow';
import { rowKey, type DocumentEditing, type DrawerView } from './useDocumentEditing';

const VIEWS: { value: DrawerView; label: string }[] = [
  { value: 'fields', label: 'Fields' },
  { value: 'text', label: 'Text' }
];

/** The open document, and leaving it: text that was typed and not applied is asked about. */
export function useDocumentDrawer(
  editing: DocumentEditing,
  isVisible: boolean,
  stubLoading: StubLoading
) {
  const { open, rows, setOpen } = editing;
  const isDirty = useRef(false);
  const at = open ? rows.findIndex(row => rowKey(row) === open.key) : -1;
  const row = rows.at(at);

  const go = async (next: typeof open) => {
    if (isDirty.current && at !== -1) {
      const isSure = await hostDialogs.confirm({
        title: 'Discard Your Text?',
        message: 'What you typed in this document has not been applied.',
        confirmText: 'Discard',
        cancelText: 'Keep Editing',
        isDangerous: true
      });
      if (!isSure) return;
    }
    isDirty.current = false;
    setOpen(next);
  };
  const close = () => void go(undefined);
  const show = (target: DocumentRow | undefined, view: DrawerView = open?.view ?? 'fields') => {
    if (target) void go({ key: rowKey(target), view });
  };

  const drawer: DrawerContent | undefined =
    open && at !== -1 && row
      ? {
          title: (
            <>
              <code className="text-text-primary min-w-0 truncate font-mono">
                {documentName(row)}
              </code>
              {row.staged && <MarkBadge staged={row.staged} />}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <SegmentedControl
                  size="sm"
                  ariaLabel="Show the document as"
                  value={open.view}
                  options={VIEWS}
                  onChange={view => show(row, view)}
                />
                <StepButton label="Previous document" row={rows[at - 1]} onGo={show} isUp />
                <StepButton label="Next document" row={rows[at + 1]} onGo={show} />
              </div>
            </>
          ),
          body: (
            <DrawerBody
              key={`${open.key}:${open.view}`}
              row={row}
              view={open.view}
              editing={editing}
              isVisible={isVisible}
              stubLoading={stubLoading}
              onDirtyChange={next => {
                isDirty.current = next;
              }}
            />
          )
        }
      : undefined;
  return { drawer, show, close };
}

function StepButton({
  label,
  row,
  isUp = false,
  onGo
}: {
  readonly label: string;
  readonly row: DocumentRow | undefined;
  readonly isUp?: boolean;
  readonly onGo: (row: DocumentRow) => void;
}) {
  const Icon = isUp ? ChevronUp : ChevronDown;
  return (
    <Button
      variant="icon"
      size="sm"
      title={label}
      aria-label={label}
      disabled={!row}
      onClick={() => row && onGo(row)}
    >
      <Icon size={13} aria-hidden="true" />
    </Button>
  );
}

function documentName({ document }: DocumentRow): string {
  const id = objectEntry(knownFields(document), '_id');
  return id ? previewText(id, 80) : 'Document without _id';
}

function DrawerBody({
  row,
  view,
  editing,
  isVisible,
  stubLoading,
  onDirtyChange
}: {
  readonly row: DocumentRow;
  readonly view: DrawerView;
  readonly editing: DocumentEditing;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
  readonly onDirtyChange: (isDirty: boolean) => void;
}) {
  const { document } = row;
  if (document.kind !== 'document') {
    return <StubRow row={row} document={document} loading={stubLoading} editing={editing} />;
  }
  if (view === 'text') {
    const isUnwritten = row.mark === 'new' && document.value.entries.length === 1;
    return (
      <DocumentText
        document={document.value}
        isNew={isUnwritten}
        refusal={rowRefusal(editing.scope, row)}
        onApply={next => editing.commitDocument(row, next)}
        onDirtyChange={onDirtyChange}
      />
    );
  }
  return (
    <div className="min-h-0 flex-1">
      <DocumentsTree
        editing={editing}
        rows={[row]}
        label="Fields"
        isVisible={isVisible}
        stubLoading={stubLoading}
      />
    </div>
  );
}
