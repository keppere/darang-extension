// ──────────────────────────────────────────────
// The tab a collection opens: a bar with the query, the documents in the app's table (or as a tree or JSON), one of them in
// a drawer beside the others, and what was changed and is not saved yet.
// ──────────────────────────────────────────────

import type { Dispatch, KeyboardEvent } from 'react';
import { Lock } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, LogoLoader, type MenuItem } from '@host/renderer/ui';
import type { MongoCollectionInfo } from '@ext/dialect-mongodb/shared/ops';
import type { DocumentRow } from '@ext/dialect-mongodb/shared/stagedRows';
import {
  MONGO_INDEXES_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND,
  openChangesTab,
  openCollectionTab,
  type MongoCollectionRef
} from '../collectionTabs';
import { MONGO_PIPELINE_TAB_KIND } from '../pipeline/pipelineTab';
import { ScreenFooter } from '../table/ScreenFooter';
import { WithDrawer } from '../table/WithDrawer';
import { openExportDialog, openImportDialog } from '../transfer/transferDialog.store';
import { useDocumentDrawer } from './DocumentDrawer';
import { DocumentsFooterActions } from './DocumentsFooterActions';
import { DocumentsJson } from './DocumentsJson';
import { CentredMessage, ConnectButton, Notice } from './DocumentsNotices';
import { DocumentsTable } from './DocumentsTable';
import { DocumentsTree } from './DocumentsTree';
import { EditBar } from './EditBar';
import { EditDialogs } from './EditDialogs';
import { EditMenu } from './EditMenu';
import { MongoFilterBar } from './MongoFilterBar';
import {
  rangeText,
  type DocumentsAction,
  type DocumentsPage,
  type DocumentsState
} from './documentsState';
import type { StubLoading } from './StubRow';
import { useDocumentEditing, type DocumentEditing } from './useDocumentEditing';
import { useMongoDocuments } from './useMongoDocuments';

const KIND_NAMES: Readonly<Record<MongoCollectionInfo['kind'], string>> = {
  collection: 'collection',
  view: 'view',
  timeseries: 'time series collection'
};

export function MongoDocumentsTab({ tabId, isActive, payload }: TabViewProps<'mongo-documents'>) {
  const documents = useMongoDocuments(tabId, payload);
  const editing = useDocumentEditing(tabId, payload, documents);
  const { state, dispatch, isConnected } = documents;
  const { load, page, info, stubRead } = state;
  const isLoading = isConnected && load.kind === 'loading';
  const { connectionId, database, collection } = payload;
  const stubLoading = { at: stubRead?.at, isConnected, dispatch };
  const { drawer, show, close } = useDocumentDrawer(editing, isActive, stubLoading);

  const handleKeyDown = (event: KeyboardEvent) => {
    const isUndo = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'z';
    // In a text box it undoes what was typed there.
    if (!isUndo || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    editing.stage({ type: 'undoLast' });
  };

  return (
    <div
      data-testid="mongo-documents-tab"
      data-collection={payload.collection}
      className="bg-bg-app flex h-full min-h-0 flex-col"
    >
      <MongoFilterBar
        target={payload}
        state={state}
        isLoading={isLoading}
        isConnected={isConnected}
        dispatch={dispatch}
        badges={info.kind === 'known' && <InfoBadges info={info.info} />}
        moreItems={collectionItems(payload, state, dispatch)}
        onAdd={editing.addDocument}
      />
      <Notices
        connectionId={connectionId}
        state={state}
        isConnected={isConnected}
        dispatch={dispatch}
      />
      <WithDrawer drawer={drawer} onClose={close}>
        <div
          className="flex min-h-0 flex-1 flex-col"
          aria-busy={isLoading}
          onKeyDown={handleKeyDown}
        >
          {page ? (
            <PageView
              tableKey={`mongo:${connectionId}:${database}.${collection}`}
              page={page}
              state={state}
              editing={editing}
              isVisible={isActive}
              stubLoading={stubLoading}
              dispatch={dispatch}
              onOpen={show}
              onSelect={row => editing.open && show(row)}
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
      </WithDrawer>
      <EditBar editing={editing} isActive={isActive} />
      <EditMenu editing={editing} />
      <EditDialogs editing={editing} />
    </div>
  );
}

/** What else can be done with the collection: in the menu at the end of the bar. */
function collectionItems(
  target: MongoCollectionRef,
  state: DocumentsState,
  dispatch: Dispatch<DocumentsAction>
): MenuItem[] {
  const info = state.info.kind === 'known' ? state.info.info : undefined;
  const isView = info?.kind === 'view';
  return [
    {
      label: 'Import Documents…',
      disabled: info?.insertRefusal !== undefined,
      onClick: () => openImportDialog({ ...target, onWritten: () => dispatch({ type: 'refresh' }) })
    },
    {
      label: 'Export These Documents…',
      onClick: () => openExportDialog({ ...target, query: state.query })
    },
    { divider: true },
    { label: 'Schema', onClick: () => openCollectionTab(MONGO_SCHEMA_TAB_KIND, target) },
    ...(isView
      ? []
      : [{ label: 'Indexes', onClick: () => openCollectionTab(MONGO_INDEXES_TAB_KIND, target) }]),
    { label: 'Pipeline', onClick: () => openCollectionTab(MONGO_PIPELINE_TAB_KIND, target) },
    ...(isView ? [] : [{ label: 'Watch Changes', onClick: () => openChangesTab(target) }])
  ];
}

interface PartProps {
  readonly state: DocumentsState;
  readonly dispatch: Dispatch<DocumentsAction>;
}

function InfoBadges({ info }: { readonly info: MongoCollectionInfo }) {
  if (info.kind === 'collection' && !info.isCapped && !info.shardKey) return null;
  return (
    <div className="flex h-7 shrink-0 items-center gap-1">
      {info.kind !== 'collection' && <Badge>{KIND_NAMES[info.kind]}</Badge>}
      {info.isCapped && <Badge>capped</Badge>}
      {info.shardKey && <Badge title={`Shard key: ${info.shardKey.join(', ')}`}>sharded</Badge>}
    </div>
  );
}

interface ConnectedPartProps extends PartProps {
  readonly connectionId: string;
  readonly isConnected: boolean;
}

function Notices({ connectionId, state, isConnected, dispatch }: ConnectedPartProps) {
  const { info, load, page, view } = state;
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
          The order of the documents changed, because the index it came from is gone. The list
          starts from the first document again.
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
          These documents are large, so {page.documents.length} were read at first. Load more to go
          on from there.
        </Notice>
      )}
      {view === 'table' && page && areAllUnloaded(page) && (
        <Notice testId="mongo-documents-all-large" tone="info">
          Too large to load with the list, so only their _id is shown. Double-click the number of a
          row to load its document.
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

/** No row then has a cell of its own to say so in. */
const areAllUnloaded = ({ documents }: DocumentsPage) =>
  documents.length > 0 && documents.every(({ kind }) => kind !== 'document');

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
  stubLoading,
  dispatch,
  onOpen,
  onSelect
}: PartProps & {
  readonly tableKey: string;
  readonly page: DocumentsPage;
  readonly editing: DocumentEditing;
  readonly isVisible: boolean;
  readonly stubLoading: StubLoading;
  readonly onOpen: (row: DocumentRow) => void;
  readonly onSelect: (row: DocumentRow) => void;
}) {
  const { view, format, load, count } = state;
  const { isConnected } = stubLoading;
  const isEmpty = editing.rows.length === 0;
  const text = rangeText(page, count);
  const actions = (
    <DocumentsFooterActions state={state} isConnected={isConnected} dispatch={dispatch} />
  );
  if (view === 'table' && !isEmpty) {
    return (
      <DocumentsTable
        tableKey={tableKey}
        state={state}
        dispatch={dispatch}
        editing={editing}
        stubLoading={stubLoading}
        footerText={text}
        footerActions={actions}
        onOpen={onOpen}
        onSelect={onSelect}
      />
    );
  }
  const isRunning = isConnected && load.kind === 'loading';
  return (
    <>
      <div className="min-h-0 flex-1">
        {isEmpty ? (
          <EmptyPage page={page} state={state} dispatch={dispatch} />
        ) : view === 'tree' ? (
          // Another list starts with nothing opened or closed by hand.
          <DocumentsTree
            key={page.id}
            editing={editing}
            rows={editing.rows}
            label="Documents"
            isVisible={isVisible}
            stubLoading={stubLoading}
          />
        ) : (
          <DocumentsJson
            key={page.id}
            editing={editing}
            format={format}
            isVisible={isVisible}
            stubLoading={stubLoading}
          />
        )}
      </div>
      <ScreenFooter
        text={text}
        isRunning={isRunning}
        elapsedMs={page.elapsedMs}
        refreshTestId="mongo-documents-refresh"
        canRefresh={isConnected}
        onRefresh={() => dispatch({ type: 'refresh' })}
      >
        {page.next && isConnected && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="mongo-documents-load-more"
            disabled={isRunning}
            onClick={() => dispatch({ type: 'loadMore' })}
          >
            Load More
          </Button>
        )}
        {actions}
      </ScreenFooter>
    </>
  );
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
