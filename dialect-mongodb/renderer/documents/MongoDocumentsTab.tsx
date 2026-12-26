// ──────────────────────────────────────────────
// The tab a collection opens: a filter bar, one page of documents as a table, JSON or a tree, what was changed in them
// and is not saved yet, and a pager.
// ──────────────────────────────────────────────

import type { Dispatch, KeyboardEvent } from 'react';
import { FileDown, FileJson, FileUp, Lock, Plus } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import type { DocumentTextFormat } from '@ext/dialect-mongodb/shared/documentRows';
import type { MongoCollectionInfo } from '@ext/dialect-mongodb/shared/ops';
import { openExportDialog, openImportDialog } from '../transfer/transferDialog.store';
import { CentredMessage, ConnectButton, Notice } from './DocumentsNotices';
import { DocumentsJson } from './DocumentsJson';
import { DocumentsPager } from './DocumentsPager';
import { DocumentsTable } from './DocumentsTable';
import { DocumentsTree } from './DocumentsTree';
import { EditBar } from './EditBar';
import { EditDialogs } from './EditDialogs';
import { EditMenu } from './EditMenu';
import { MongoFilterBar } from './MongoFilterBar';
import {
  pageOffset,
  type DocumentsAction,
  type DocumentsPage,
  type DocumentsState,
  type DocumentsView
} from './documentsState';
import { useDocumentEditing, type DocumentEditing } from './useDocumentEditing';
import { useMongoDocuments } from './useMongoDocuments';

const VIEWS: { value: DocumentsView; label: string }[] = [
  { value: 'table', label: 'Table' },
  { value: 'json', label: 'JSON' },
  { value: 'tree', label: 'Tree' }
];

const FORMATS: { value: DocumentTextFormat; label: string }[] = [
  { value: 'shell', label: 'Shell' },
  { value: 'ejson', label: 'EJSON' }
];

const KIND_NAMES: Readonly<Record<MongoCollectionInfo['kind'], string>> = {
  collection: 'collection',
  view: 'view',
  timeseries: 'time series collection'
};

export function MongoDocumentsTab({ tabId, isActive, payload }: TabViewProps<'mongo-documents'>) {
  const documents = useMongoDocuments(tabId, payload);
  const editing = useDocumentEditing(tabId, payload, documents);
  const { state, dispatch, isConnected } = documents;
  const { load, page, count, pageSize } = state;
  const isLoading = isConnected && load.kind === 'loading';
  const { connectionId, database, collection } = payload;

  const handleKeyDown = (event: KeyboardEvent) => {
    const isUndo = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'z';
    if (!isUndo) return;
    event.preventDefault();
    editing.stage({ type: 'undoLast' });
  };

  return (
    <div data-testid="mongo-documents-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <Header
        database={database}
        collection={collection}
        state={state}
        dispatch={dispatch}
        onAdd={editing.addDocument}
        onImport={() =>
          openImportDialog({ ...payload, onWritten: () => dispatch({ type: 'refresh' }) })
        }
        onExport={() => openExportDialog({ ...payload, query: state.query })}
      />
      <MongoFilterBar
        target={payload}
        state={state}
        isLoading={isLoading}
        isConnected={isConnected}
        dispatch={dispatch}
      />
      <Notices
        connectionId={connectionId}
        state={state}
        isConnected={isConnected}
        dispatch={dispatch}
      />
      <div className="min-h-0 flex-1" aria-busy={isLoading} onKeyDown={handleKeyDown}>
        {page ? (
          <PageView
            tableKey={`mongo:${connectionId}:${database}.${collection}`}
            page={page}
            state={state}
            editing={editing}
            isVisible={isActive}
            isConnected={isConnected}
            dispatch={dispatch}
          />
        ) : (
          <NoPage
            connectionId={connectionId}
            state={state}
            isConnected={isConnected}
            dispatch={dispatch}
          />
        )}
      </div>
      <EditBar editing={editing} />
      <DocumentsPager
        page={page}
        count={count}
        pageSize={pageSize}
        isLoading={isLoading}
        isConnected={isConnected}
        dispatch={dispatch}
      />
      <EditMenu editing={editing} />
      <EditDialogs editing={editing} />
    </div>
  );
}

interface PartProps {
  readonly state: DocumentsState;
  readonly dispatch: Dispatch<DocumentsAction>;
}

function Header({
  database,
  collection,
  state,
  dispatch,
  onAdd,
  onImport,
  onExport
}: PartProps & {
  readonly database: string;
  readonly collection: string;
  readonly onAdd: () => void;
  readonly onImport: () => void;
  readonly onExport: () => void;
}) {
  const { view, format, info } = state;
  const importRefusal = info.kind === 'known' ? info.info.insertRefusal : undefined;
  return (
    <div className="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
      {/* A long name is cut down to this width before the buttons move to a line of their own. */}
      <div className="flex min-w-0 flex-1 basis-24 items-center gap-2">
        <FileJson size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2
          className="text-text-primary m-0 flex min-w-0 font-mono text-sm font-semibold"
          title={`${database}.${collection}`}
        >
          {/* Where there is no room for both, the database is cut before the collection. */}
          <span className="min-w-0 truncate">{database}</span>
          <span className="max-w-full shrink-0 truncate">.{collection}</span>
        </h2>
        {info.kind === 'known' && <InfoBadges info={info.info} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" data-testid="mongo-document-add" onClick={onAdd}>
          <Plus size={13} aria-hidden="true" />
          Add Document
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-documents-import"
          disabled={importRefusal !== undefined}
          title={importRefusal ?? 'Import documents from a file'}
          onClick={onImport}
        >
          <FileUp size={13} aria-hidden="true" />
          Import
        </Button>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-documents-export"
          title="Export these documents to a file"
          onClick={onExport}
        >
          <FileDown size={13} aria-hidden="true" />
          Export
        </Button>
        {view === 'json' && (
          <SegmentedControl
            size="sm"
            ariaLabel="Text format"
            value={format}
            options={FORMATS}
            onChange={value => dispatch({ type: 'setFormat', format: value })}
          />
        )}
        <SegmentedControl
          size="sm"
          ariaLabel="View"
          value={view}
          options={VIEWS}
          onChange={value => dispatch({ type: 'setView', view: value })}
        />
      </div>
    </div>
  );
}

function InfoBadges({ info }: { readonly info: MongoCollectionInfo }) {
  return (
    <>
      {info.kind !== 'collection' && <Badge>{KIND_NAMES[info.kind]}</Badge>}
      {info.isCapped && <Badge>capped</Badge>}
      {info.shardKey && <Badge title={`Shard key: ${info.shardKey.join(', ')}`}>sharded</Badge>}
    </>
  );
}

interface ConnectedPartProps extends PartProps {
  readonly connectionId: string;
  readonly isConnected: boolean;
}

function Notices({ connectionId, state, isConnected, dispatch }: ConnectedPartProps) {
  const { info, load, page } = state;
  return (
    <>
      {info.kind === 'known' && info.info.editRefusal && (
        <Notice testId="mongo-documents-edit-refusal" tone="info">
          <Lock size={12} className="shrink-0" aria-hidden="true" />
          {info.info.editRefusal}
        </Notice>
      )}
      {info.kind === 'failed' && (
        <Notice testId="mongo-documents-info-failed" tone="warning">
          The details of this collection could not be read: {info.message}
        </Notice>
      )}
      {page?.isFirstPageAgain && (
        <Notice testId="mongo-documents-first-page-again" tone="warning">
          The order of the documents changed, because the index it came from is gone. This is the
          first page again.
        </Notice>
      )}
      {page?.sortsInMemory && (
        <Notice testId="mongo-documents-memory-sort" tone="warning">
          No index gives this order, so the server sorts in memory. That can be slow on a large
          collection.
        </Notice>
      )}
      {page?.isCut && (
        <Notice testId="mongo-documents-cut" tone="info">
          These documents are large, so this page ends after {page.documents.length}. The next page
          goes on from there.
        </Notice>
      )}
      {page && !isConnected && (
        <Notice testId="mongo-documents-disconnected" tone="warning">
          Disconnected. These documents were loaded before.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {page && isConnected && load.kind === 'failed' && (
        <Notice testId="mongo-documents-error" tone="error">
          <span className="min-w-0 break-words">{load.message}</span>
          <RetryButton label="Retry" dispatch={dispatch} />
        </Notice>
      )}
    </>
  );
}

function RetryButton({
  label,
  dispatch
}: Pick<PartProps, 'dispatch'> & { readonly label: string }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      data-testid="mongo-documents-retry"
      onClick={() => dispatch({ type: 'retry' })}
    >
      {label}
    </Button>
  );
}

/** Nothing was loaded yet, or what was loaded belonged to another query. */
function NoPage({ connectionId, state, isConnected, dispatch }: ConnectedPartProps) {
  const { load } = state;
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-documents-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (load.kind === 'failed') {
    return (
      <CentredMessage testId="mongo-documents-error" title="The documents could not be loaded">
        <p role="alert" className="text-error m-0 max-w-xl break-words">
          {load.message}
        </p>
        <RetryButton label="Retry" dispatch={dispatch} />
      </CentredMessage>
    );
  }
  if (load.kind === 'stopped') {
    return (
      <CentredMessage testId="mongo-documents-stopped" title="Stopped">
        <RetryButton label="Run again" dispatch={dispatch} />
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-documents-loading">
      <LogoLoader size="md" />
    </div>
  );
}

function PageView({
  tableKey,
  page,
  state,
  editing,
  isVisible,
  isConnected,
  dispatch
}: PartProps & {
  readonly tableKey: string;
  readonly page: DocumentsPage;
  readonly editing: DocumentEditing;
  readonly isVisible: boolean;
  readonly isConnected: boolean;
}) {
  const { view, format, stubRead } = state;
  if (editing.rows.length === 0) return <EmptyPage page={page} state={state} dispatch={dispatch} />;
  const stubLoading = { at: stubRead?.at, isConnected, dispatch };
  switch (view) {
    case 'table':
      return <DocumentsTable tableKey={tableKey} editing={editing} stubLoading={stubLoading} />;
    // A new page starts with nothing opened or closed by hand.
    case 'json':
      return (
        <DocumentsJson
          key={page.id}
          editing={editing}
          format={format}
          isVisible={isVisible}
          stubLoading={stubLoading}
        />
      );
    case 'tree':
      return (
        <DocumentsTree
          key={page.id}
          editing={editing}
          offset={pageOffset(page)}
          isVisible={isVisible}
          stubLoading={stubLoading}
        />
      );
    default:
      return view satisfies never;
  }
}

function EmptyPage({ page, state, dispatch }: PartProps & { readonly page: DocumentsPage }) {
  const { info } = state;
  const kind = KIND_NAMES[info.kind === 'known' ? info.info.kind : 'collection'];
  if (page.missing) {
    const { source } = page.missing;
    const title =
      source === undefined
        ? `This ${kind} is no longer there`
        : `This view reads "${source}", which is no longer there`;
    return <CentredMessage testId="mongo-documents-missing" title={title} />;
  }
  if (pageOffset(page) > 0) {
    return (
      <CentredMessage testId="mongo-documents-empty" title="There are no more documents">
        <Button variant="secondary" size="sm" onClick={() => dispatch({ type: 'previous' })}>
          Previous page
        </Button>
      </CentredMessage>
    );
  }
  if (page.query.filterEjson !== undefined) {
    return (
      <CentredMessage testId="mongo-documents-no-match" title="No document matches the filter">
        <Button variant="secondary" size="sm" onClick={() => dispatch({ type: 'reset' })}>
          Reset
        </Button>
      </CentredMessage>
    );
  }
  return <CentredMessage testId="mongo-documents-empty" title={`This ${kind} has no documents`} />;
}
